using System.Data;
using System.Globalization;
using System.Text;
using Microsoft.Data.SqlClient;
using MySqlConnector;

var sourceConnStr = GetArg(args, "--source")
    ?? "Server=localhost;Database=PMSDB10;Trusted_Connection=True;TrustServerCertificate=True;";
var targetConnStr = GetArg(args, "--target")
    ?? "Server=localhost;Port=3306;Database=PMSDB10;User=root;Password=root;";
var truncate = !args.Contains("--no-truncate", StringComparer.OrdinalIgnoreCase);
var dumpPath = GetArg(args, "--dump");

Console.WriteLine("SQL Server -> MySQL Data Copier");
Console.WriteLine($"Source: {MaskPassword(sourceConnStr)}");
Console.WriteLine($"Target: {MaskPassword(targetConnStr)}");
Console.WriteLine($"Mode  : {(truncate ? "Truncate & Copy" : "Insert Ignore (Keep Existing)")}");
if (!string.IsNullOrWhiteSpace(dumpPath))
    Console.WriteLine($"Dump  : {dumpPath}");
Console.WriteLine();

await using var sqlConn = new SqlConnection(sourceConnStr);
await sqlConn.OpenAsync();
Console.WriteLine("Connected to SQL Server.");

await using var myConn = new MySqlConnection(targetConnStr);
await myConn.OpenAsync();
Console.WriteLine("Connected to MySQL.");

var myTables = await GetMySqlTablesAsync(myConn);
var sqlTables = await GetSqlServerTablesAsync(sqlConn);

StreamWriter? dumpWriter = null;
if (!string.IsNullOrWhiteSpace(dumpPath))
{
    var dir = Path.GetDirectoryName(Path.GetFullPath(dumpPath));
    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
    dumpWriter = new StreamWriter(dumpPath, false, new UTF8Encoding(false));
    await dumpWriter.WriteLineAsync("-- MySQL Data Dump exported from SQL Server");
    await dumpWriter.WriteLineAsync("SET FOREIGN_KEY_CHECKS = 0;");
    await dumpWriter.WriteLineAsync("SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';");
    await dumpWriter.WriteLineAsync();
}

await ExecuteMySqlAsync(myConn, "SET FOREIGN_KEY_CHECKS = 0; SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';");

long totalRows = 0;
try
{
    foreach (var table in myTables)
    {
        if (string.Equals(table, "__EFMigrationsHistory", StringComparison.OrdinalIgnoreCase))
            continue;

        if (!sqlTables.TryGetValue(table, out var sqlTableExact))
        {
            Console.WriteLine($"[SKIP] {table} (not found in SQL Server)");
            continue;
        }

        var myCols = await GetMySqlColumnsAsync(myConn, table);
        var sqlCols = await GetSqlServerColumnsAsync(sqlConn, sqlTableExact.Schema, sqlTableExact.Name);

        var commonCols = myCols
            .Where(mc => sqlCols.ContainsKey(mc))
            .Select(mc => (MyCol: mc, SqlCol: sqlCols[mc]))
            .ToList();

        if (commonCols.Count == 0)
        {
            Console.WriteLine($"[SKIP] {table} (no matching columns)");
            continue;
        }

        if (truncate)
        {
            await ExecuteMySqlAsync(myConn, $"TRUNCATE TABLE `{table}`;");
            if (dumpWriter is not null)
                await dumpWriter.WriteLineAsync($"TRUNCATE TABLE `{table}`;");
        }

        var selectSql = $"SELECT {string.Join(", ", commonCols.Select(c => $"[{c.SqlCol}]"))} FROM [{sqlTableExact.Schema}].[{sqlTableExact.Name}]";
        await using var sqlCmd = new SqlCommand(selectSql, sqlConn) { CommandTimeout = 300 };
        await using var reader = await sqlCmd.ExecuteReaderAsync();

        var insertVerb = truncate ? "INSERT INTO" : "INSERT IGNORE INTO";
        var colList = string.Join(", ", commonCols.Select(c => $"`{c.MyCol}`"));

        const int batchSize = 200;
        var batch = new List<object?[]>(batchSize);
        long tableRows = 0;

        while (await reader.ReadAsync())
        {
            var row = new object?[commonCols.Count];
            for (var i = 0; i < commonCols.Count; i++)
            {
                var val = reader.GetValue(i);
                row[i] = val == DBNull.Value ? null : val;
            }
            batch.Add(row);

            if (batch.Count >= batchSize)
            {
                await InsertBatchAsync(myConn, insertVerb, table, colList, commonCols.Count, batch, dumpWriter);
                tableRows += batch.Count;
                batch.Clear();
            }
        }

        if (batch.Count > 0)
        {
            await InsertBatchAsync(myConn, insertVerb, table, colList, commonCols.Count, batch, dumpWriter);
            tableRows += batch.Count;
            batch.Clear();
        }

        totalRows += tableRows;
        Console.WriteLine($"[OK]   {table,-45} {tableRows,8} rows");
    }
}
finally
{
    await ExecuteMySqlAsync(myConn, "SET FOREIGN_KEY_CHECKS = 1;");
    if (dumpWriter is not null)
    {
        await dumpWriter.WriteLineAsync();
        await dumpWriter.WriteLineAsync("SET FOREIGN_KEY_CHECKS = 1;");
        await dumpWriter.DisposeAsync();
    }
}

Console.WriteLine();
Console.WriteLine($"Done! Copied {totalRows} total rows.");

static async Task InsertBatchAsync(
    MySqlConnection myConn,
    string insertVerb,
    string table,
    string colList,
    int colCount,
    List<object?[]> rows,
    StreamWriter? dumpWriter)
{
    var sb = new StringBuilder();
    sb.Append($"{insertVerb} `{table}` ({colList}) VALUES ");

    await using var cmd = new MySqlCommand { Connection = myConn, CommandTimeout = 300 };

    for (var r = 0; r < rows.Count; r++)
    {
        if (r > 0) sb.Append(',');
        sb.Append('(');
        for (var c = 0; c < colCount; c++)
        {
            if (c > 0) sb.Append(',');
            var pName = $"@p{r}_{c}";
            sb.Append(pName);
            var val = NormalizeValue(rows[r][c]);
            cmd.Parameters.AddWithValue(pName, val ?? DBNull.Value);
        }
        sb.Append(')');
    }

    cmd.CommandText = sb.ToString();
    await cmd.ExecuteNonQueryAsync();

    if (dumpWriter is not null)
    {
        var dumpSb = new StringBuilder();
        dumpSb.Append($"{insertVerb} `{table}` ({colList}) VALUES ");
        for (var r = 0; r < rows.Count; r++)
        {
            if (r > 0) dumpSb.Append(',');
            dumpSb.Append('(');
            for (var c = 0; c < colCount; c++)
            {
                if (c > 0) dumpSb.Append(',');
                dumpSb.Append(FormatSqlLiteral(NormalizeValue(rows[r][c])));
            }
            dumpSb.Append(')');
        }
        dumpSb.Append(';');
        await dumpWriter.WriteLineAsync(dumpSb.ToString());
    }
}

static object? NormalizeValue(object? val) => val switch
{
    null => null,
    Guid g => g.ToString(),
    DateTimeOffset dto => dto.UtcDateTime,
    DateOnly d => d.ToDateTime(TimeOnly.MinValue),
    TimeOnly t => t.ToTimeSpan(),
    _ => val
};

static string FormatSqlLiteral(object? val) => val switch
{
    null => "NULL",
    bool b => b ? "1" : "0",
    byte or sbyte or short or ushort or int or uint or long or ulong => Convert.ToString(val, CultureInfo.InvariantCulture)!,
    float or double or decimal => Convert.ToString(val, CultureInfo.InvariantCulture)!,
    DateTime dt => $"'{dt:yyyy-MM-dd HH:mm:ss.ffffff}'",
    TimeSpan ts => $"'{ts:hh\\:mm\\:ss\\.ffffff}'",
    byte[] bytes => $"0x{Convert.ToHexString(bytes)}",
    _ => $"'{val.ToString()!.Replace("\\", "\\\\").Replace("'", "\\'").Replace("\r", "\\r").Replace("\n", "\\n")}'"
};

static async Task<List<string>> GetMySqlTablesAsync(MySqlConnection conn)
{
    var list = new List<string>();
    await using var cmd = new MySqlCommand(
        "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME;",
        conn);
    await using var r = await cmd.ExecuteReaderAsync();
    while (await r.ReadAsync()) list.Add(r.GetString(0));
    return list;
}

static async Task<List<string>> GetMySqlColumnsAsync(MySqlConnection conn, string table)
{
    var list = new List<string>();
    await using var cmd = new MySqlCommand(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @t ORDER BY ORDINAL_POSITION;",
        conn);
    cmd.Parameters.AddWithValue("@t", table);
    await using var r = await cmd.ExecuteReaderAsync();
    while (await r.ReadAsync()) list.Add(r.GetString(0));
    return list;
}

static async Task<Dictionary<string, (string Schema, string Name)>> GetSqlServerTablesAsync(SqlConnection conn)
{
    var dict = new Dictionary<string, (string, string)>(StringComparer.OrdinalIgnoreCase);
    await using var cmd = new SqlCommand(
        "SELECT TABLE_SCHEMA, TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE';",
        conn);
    await using var r = await cmd.ExecuteReaderAsync();
    while (await r.ReadAsync())
    {
        var schema = r.GetString(0);
        var name = r.GetString(1);
        dict.TryAdd(name, (schema, name));
    }
    return dict;
}

static async Task<Dictionary<string, string>> GetSqlServerColumnsAsync(SqlConnection conn, string schema, string table)
{
    var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    await using var cmd = new SqlCommand(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @s AND TABLE_NAME = @t;",
        conn);
    cmd.Parameters.AddWithValue("@s", schema);
    cmd.Parameters.AddWithValue("@t", table);
    await using var r = await cmd.ExecuteReaderAsync();
    while (await r.ReadAsync())
    {
        var col = r.GetString(0);
        dict.TryAdd(col, col);
    }
    return dict;
}

static async Task ExecuteMySqlAsync(MySqlConnection conn, string sql)
{
    await using var cmd = new MySqlCommand(sql, conn) { CommandTimeout = 120 };
    await cmd.ExecuteNonQueryAsync();
}

static string? GetArg(string[] args, string name)
{
    for (var i = 0; i < args.Length - 1; i++)
        if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
            return args[i + 1];
    return null;
}

static string MaskPassword(string connStr)
{
    var idx = connStr.IndexOf("Password=", StringComparison.OrdinalIgnoreCase);
    if (idx < 0) return connStr;
    var end = connStr.IndexOf(';', idx);
    return end < 0 ? connStr[..(idx + 9)] + "***" : connStr[..(idx + 9)] + "***" + connStr[end..];
}          
