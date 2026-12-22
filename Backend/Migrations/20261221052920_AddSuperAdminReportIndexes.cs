using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace AuthDemo.Migrations
{
    /// <inheritdoc />
    public partial class AddSuperAdminReportIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<string>(
                name: "Status",
                table: "PurchaseOrders",
                type: "varchar(255)",
                nullable: false,
                oldClrType: typeof(string),
                oldType: "longtext")
                .Annotation("MySql:CharSet", "utf8mb4")
                .OldAnnotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.CreateIndex(
                name: "IX_Users_Role_IsActive_PharmacyId",
                table: "Users",
                columns: new[] { "Role", "IsActive", "PharmacyId" });

            migrationBuilder.CreateIndex(
                name: "IX_PurchaseOrders_PharmacyId_OrderDate_Status",
                table: "PurchaseOrders",
                columns: new[] { "PharmacyId", "OrderDate", "Status" });

            migrationBuilder.CreateIndex(
                name: "IX_Prescriptions_PharmacyId_PrescriptionDate",
                table: "Prescriptions",
                columns: new[] { "PharmacyId", "PrescriptionDate" });

            migrationBuilder.CreateIndex(
                name: "IX_PharmacyBills_PharmacyId_BillDate_PaymentStatus",
                table: "PharmacyBills",
                columns: new[] { "PharmacyId", "BillDate", "PaymentStatus" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Users_Role_IsActive_PharmacyId",
                table: "Users");

            migrationBuilder.DropIndex(
                name: "IX_PurchaseOrders_PharmacyId_OrderDate_Status",
                table: "PurchaseOrders");

            migrationBuilder.DropIndex(
                name: "IX_Prescriptions_PharmacyId_PrescriptionDate",
                table: "Prescriptions");

            migrationBuilder.DropIndex(
                name: "IX_PharmacyBills_PharmacyId_BillDate_PaymentStatus",
                table: "PharmacyBills");

            migrationBuilder.AlterColumn<string>(
                name: "Status",
                table: "PurchaseOrders",
                type: "longtext",
                nullable: false,
                oldClrType: typeof(string),
                oldType: "varchar(255)")
                .Annotation("MySql:CharSet", "utf8mb4")
                .OldAnnotation("MySql:CharSet", "utf8mb4");
        }
    }
}
