using System.ComponentModel.DataAnnotations;

namespace AuthDemo.Models;

public sealed class PharmacyOperationIdempotency
{
    public long Id { get; set; }
    [MaxLength(40)] public string Operation { get; set; } = "";
    public int PharmacyId { get; set; }
    public int BranchId { get; set; }
    public int UserId { get; set; }
    public int TargetId { get; set; }
    [MaxLength(100)] public string IdempotencyKey { get; set; } = "";
    [MaxLength(64)] public string RequestHash { get; set; } = "";
    [MaxLength(2000)] public string ResultJson { get; set; } = "";
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public sealed class PharmacyOperationException : Exception
{
    public int HttpStatus { get; }
    public string Code { get; }
    public string Operation { get; }
    public int? PrescriptionId { get; }
    public bool Retryable { get; }
    public bool Committed { get; }

    public PharmacyOperationException(
        int httpStatus,
        string code,
        string message,
        string operation,
        int? prescriptionId = null,
        bool retryable = false,
        bool committed = false,
        Exception? innerException = null)
        : base(message, innerException)
    {
        HttpStatus = httpStatus;
        Code = code;
        Operation = operation;
        PrescriptionId = prescriptionId;
        Retryable = retryable;
        Committed = committed;
    }
}
