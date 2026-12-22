using AuthDemo.Data;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace AuthDemo.Migrations;

[DbContext(typeof(AppDbContext))]
[Migration("20261218090000_CustomizeSubscriptionPlans")]
public sealed class CustomizeSubscriptionPlans : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        AddColumnIfMissing(migrationBuilder, "PharmacistLimit", "int NULL");
        AddColumnIfMissing(migrationBuilder, "Tagline", "longtext NULL");
        AddColumnIfMissing(migrationBuilder, "Badge", "longtext NULL");
        AddColumnIfMissing(migrationBuilder, "FeaturesJson", "longtext NULL");
        AddColumnIfMissing(migrationBuilder, "Popular", "tinyint(1) NOT NULL DEFAULT 0");
    }

    private static void AddColumnIfMissing(MigrationBuilder migrationBuilder, string columnName, string sqlType)
    {
        migrationBuilder.Sql(
            $"SET @s = IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PharmacySubscriptionPlans' AND COLUMN_NAME = '{columnName}') = 0, " +
            $"'ALTER TABLE `PharmacySubscriptionPlans` ADD `{columnName}` {sqlType}', 'SELECT 1'); " +
            "PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        foreach (var column in new[] { "PharmacistLimit", "Tagline", "Badge", "FeaturesJson", "Popular" })
            migrationBuilder.DropColumn(column, "PharmacySubscriptionPlans");
    }
}
