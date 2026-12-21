variable "name" { type = string }

variable "secret_names" {
  type    = list(string)
  default = [
    "JWT_SECRET",
    "ADMIN_SECRET_KEY",
    "SEP10_SERVER_KEY",
    "ISSUER_SECRET_KEY",
    "VACCINATIONS_CONTRACT_ID",
  ]
}

variable "kms_key_arn" {
  description = "ARN of the customer-managed KMS key used to encrypt all secrets in this module. Key ownership: the platform security team owns the key policy and rotation schedule; the application team is granted decrypt-only access. Required for production; if unset, the AWS-managed key aws/secretsmanager is used (not permitted in production)."
  type        = string
  default     = null

  validation {
    condition     = var.kms_key_arn == null || can(regex("^arn:aws[a-z-]*:kms:[a-z0-9-]+:[0-9]{12}:key/[0-9a-f-]+$", var.kms_key_arn))
    error_message = "kms_key_arn must be a valid KMS key ARN (arn:aws:kms:<region>:<account>:key/<id>)."
  }
}

variable "require_customer_managed_key" {
  description = "When true (production), refuse to create secrets without a customer-managed KMS key. Encryption at rest must be configured with a key whose ownership is documented."
  type        = bool
  default     = false
}

# Encryption configuration and key ownership:
# - Every secret in this module is encrypted at rest by AWS Secrets Manager.
# - When kms_key_arn is provided, the secret is encrypted with that customer-managed
#   KMS key; otherwise the AWS-managed key aws/secretsmanager is used.
# - Key ownership: platform security team owns the KMS key policy and rotation;
#   application roles receive kms:Decrypt only. See docs/security/encryption.md.
resource "aws_secretsmanager_secret" "this" {
  for_each                = toset(var.secret_names)
  name                    = "${var.name}/${each.key}"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = 7
  tags = {
    Name       = "${var.name}-${each.key}"
    Encryption = var.kms_key_arn == null ? "aws-managed" : "customer-managed"
  }

  lifecycle {
    precondition {
      condition     = !var.require_customer_managed_key || var.kms_key_arn != null
      error_message = "Encryption at rest requires a customer-managed KMS key in production: set kms_key_arn when require_customer_managed_key is true."
    }
  }
}

output "secret_arns" {
  value = { for k, v in aws_secretsmanager_secret.this : k => v.arn }
}

output "kms_key_arn" {
  description = "KMS key ARN used to encrypt the secrets in this module (null means AWS-managed aws/secretsmanager)."
  value       = var.kms_key_arn
}

output "encryption_configured" {
  description = "True when every secret in this module is encrypted with a customer-managed KMS key."
  value       = var.kms_key_arn != null
}