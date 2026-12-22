using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace AuthDemo.Migrations
{
    /// <inheritdoc />
    public partial class AddSubscriptionEntitlementsAndSnapshots : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "AllowedPermissionKeysJson",
                table: "PharmacySubscriptionRequests",
                type: "varchar(2000)",
                maxLength: 2000,
                nullable: true)
                .Annotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.AddColumn<string>(
                name: "AllowedRolesJson",
                table: "PharmacySubscriptionRequests",
                type: "varchar(500)",
                maxLength: 500,
                nullable: true)
                .Annotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.AddColumn<string>(
                name: "CorrelationId",
                table: "PharmacySubscriptionRequests",
                type: "varchar(100)",
                maxLength: 100,
                nullable: true)
                .Annotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.AddColumn<int>(
                name: "EntitlementVersion",
                table: "PharmacySubscriptionRequests",
                type: "int",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<string>(
                name: "FeaturesJson",
                table: "PharmacySubscriptionRequests",
                type: "varchar(2000)",
                maxLength: 2000,
                nullable: true)
                .Annotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.AddColumn<int>(
                name: "MaxAdmins",
                table: "PharmacySubscriptionRequests",
                type: "int",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "MaxBranches",
                table: "PharmacySubscriptionRequests",
                type: "int",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "MaxPharmacists",
                table: "PharmacySubscriptionRequests",
                type: "int",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "PlanCode",
                table: "PharmacySubscriptionRequests",
                type: "varchar(50)",
                maxLength: 50,
                nullable: true)
                .Annotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.AddColumn<string>(
                name: "AllowedPermissionKeysJson",
                table: "PharmacySubscriptionPlans",
                type: "varchar(2000)",
                maxLength: 2000,
                nullable: true)
                .Annotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.AddColumn<string>(
                name: "AllowedRolesJson",
                table: "PharmacySubscriptionPlans",
                type: "varchar(500)",
                maxLength: 500,
                nullable: true)
                .Annotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.AddColumn<int>(
                name: "EntitlementVersion",
                table: "PharmacySubscriptionPlans",
                type: "int",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<string>(
                name: "FeaturesJson",
                table: "PharmacySubscriptionPlans",
                type: "varchar(2000)",
                maxLength: 2000,
                nullable: true)
                .Annotation("MySql:CharSet", "utf8mb4");

            migrationBuilder.AddColumn<int>(
                name: "MaxAdmins",
                table: "PharmacySubscriptionPlans",
                type: "int",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "MaxBranches",
                table: "PharmacySubscriptionPlans",
                type: "int",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "MaxPharmacists",
                table: "PharmacySubscriptionPlans",
                type: "int",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "AllowedPermissionKeysJson",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "AllowedRolesJson",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "CorrelationId",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "EntitlementVersion",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "FeaturesJson",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "MaxAdmins",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "MaxBranches",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "MaxPharmacists",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "PlanCode",
                table: "PharmacySubscriptionRequests");

            migrationBuilder.DropColumn(
                name: "AllowedPermissionKeysJson",
                table: "PharmacySubscriptionPlans");

            migrationBuilder.DropColumn(
                name: "AllowedRolesJson",
                table: "PharmacySubscriptionPlans");

            migrationBuilder.DropColumn(
                name: "EntitlementVersion",
                table: "PharmacySubscriptionPlans");

            migrationBuilder.DropColumn(
                name: "FeaturesJson",
                table: "PharmacySubscriptionPlans");

            migrationBuilder.DropColumn(
                name: "MaxAdmins",
                table: "PharmacySubscriptionPlans");

            migrationBuilder.DropColumn(
                name: "MaxBranches",
                table: "PharmacySubscriptionPlans");

            migrationBuilder.DropColumn(
                name: "MaxPharmacists",
                table: "PharmacySubscriptionPlans");
        }
    }
}
