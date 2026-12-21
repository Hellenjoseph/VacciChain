# Secrets Management for Production

This document outlines how VacciChain manages secrets in production environments.

## Overview

Secrets (Stellar keys, JWT secret, API credentials) must never be stored in flat files, environment variables visible in `docker inspect`, or baked into container images. VacciChain supports multiple secrets management backends.

This also applies to Terraform: AWS account IDs, region, state bucket names, and environment-specific values are supplied explicitly per environment (see `docs/terraform-backend.md`). Terraform state credentials (e.g. `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`) are **never** written into `.tf` files, committed `.tfvars` files, or backend configuration blocks. Backend configuration is passed at init time via a separate, uncommitted file (e.g. `-backend-config=backend.staging.hcl`) or environment variables, and those files are excluded via `.gitignore`.

## Supported Backends

### AWS Secrets Manager (Recommended)

**Setup:**

1. Create secrets in AWS Secrets Manager:
   ```bash
   aws secretsmanager create-secret \
     --name vaccichain/prod/stellar \
     --secret-string '{
       "STELLAR_NETWORK": "mainnet",
       "HORIZON_URL": "https://horizon.stellar.org",
       "SOROBAN_RPC_URL": "https://soroban-rpc.stellar.org",
       "STELLAR_NETWORK_PASSPHRASE": "Public Global Stellar Network ; September 2015",
       "VACCINATIONS_CONTRACT_ID": "C...",
       "ADMIN_SECRET_KEY": "S...",
       "ADMIN_PUBLIC_KEY": "G...",
       "SEP10_SERVER_KEY": "S...",
       "ISSUER_SECRET_KEY": "S...",
       "JWT_SECRET": "..."
     }'
   ```

2. Grant IAM permissions to ECS task role:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": [
           "secretsmanager:GetSecretValue",
           "secretsmanager:DescribeSecret"
         ],
         "Resource": "arn:aws:secretsmanager:*:*:secret:vaccichain/*"
       }
     ]
   }
   ```

3. Update ECS task definition to use `secretsManagerSecrets`:
   ```json
   {
     "name": "backend",
     "secrets": [
       {
         "name": "STELLAR_NETWORK",
         "valueFrom": "arn:aws:secretsmanager:region:account:secret:vaccichain/prod/stellar:STELLAR_NETWORK::"
       }
     ]
   }
   ```

### HashiCorp Vault

**Setup:**

1. Store secrets in Vault:
   ```bash
   vault kv put secret/vaccichain/prod \
     STELLAR_NETWORK=mainnet \
     HORIZON_URL=https://horizon.stellar.org \
     ...
   ```

2. Configure Vault agent in container:
   ```hcl
   vault {
     address = "https://vault.example.com:8200"
     retry {
       num_retries = 5
     }
   }

   auto_auth {
     method {
       type = "kubernetes"
       config = {
         role = "vaccichain"
       }
     }
   }

   template {
     source = "/etc/vault/templates/.env.tpl"
     destination = "/app/.env"
     command = "kill -HUP $MAINPID"
   }
   ```

### Environment Variables (Development Only)

For local development, use `.env` files (never commit to git):

```bash
cp .env.example .env
# Edit .env with local values
```

## Secret Rotation

### AWS Secrets Manager

1. Update secret value:
   ```bash
   aws secretsmanager update-secret \
     --secret-id vaccichain/prod/stellar \
     --secret-string '{...new values...}'
   ```

2. Restart containers to pick up new values:
   ```bash
   # ECS
   aws ecs update-service \
     --cluster vaccichain-prod \
     --service backend \
     --force-new-deployment

   # Docker Compose
   docker-compose up -d --force-recreate
   ```

### Vault

1. Update secret:
   ```bash
   vault kv put secret/vaccichain/prod KEY=new_value
   ```

2. Vault agent automatically reloads and restarts the application via the `command` hook.

## Terraform State Credentials

Terraform backend configuration and state credentials follow the same rules as application secrets:

- **No credentials in Terraform files**: Never hardcode `access_key`, `secret_key`, `token`, or account/region values in `backend` blocks or `.tf` files.
- **Separate backend config files**: Use per-environment files such as `backend.staging.hcl` / `backend.prod.hcl` that contain only non-secret values (bucket, key, region, dynamodb table). These are passed with `terraform init -backend-config=...` and are not committed if they contain account-specific identifiers.
- **Credentials via environment or profile**: Provide state credentials through `AWS_PROFILE`, environment variables, or an assumed role — never through committed files.
- **Validate per environment**: Run `terraform init -backend-config=backend.<env>.hcl` and `terraform plan` for each environment to confirm the correct state bucket is targeted before applying.

## Encryption at Rest

Every sensitive persistence layer must be encrypted at rest with a customer-managed KMS key (CMK) in production. The table below is the authoritative inventory; infrastructure tests (`infra/tests/encryption_at_rest_test.py`) fail the build if any production resource deviates from it.

| Persistence layer | Resource | Encryption | KMS key (alias) | Key owner | Rotation | Access policy |
| --- | --- | --- | --- | --- | --- | --- |
| Database volumes (EFS) | `aws_efs_file_system.backend_data` | EFS encryption at rest | `alias/vaccichain-<env>-efs` | Platform/Security team (Infra on-call) | Automatic, 365 days | ECS task role: `kms:Decrypt`, `kms:GenerateDataKey`; EFS service principal via key policy; no wildcard principals |
| Database (RDS) | `aws_db_instance.postgres` | Storage encryption (`storage_encrypted = true`) | `alias/vaccichain-<env>-rds` | Platform/Security team (Infra on-call) | Automatic, 365 days | RDS service principal via key policy; app role decrypt-only; DBA break-glass role for key administration |
| Backups (S3) | `aws_s3_bucket.backups` + `aws_db_instance.postgres` automated backups | SSE-KMS (`aws:kms`) with bucket key enabled | `alias/vaccichain-<env>-backups` | Platform/Security team (Infra on-call) | Automatic, 365 days | Backup writer role: `kms:GenerateDataKey`, `kms:Decrypt`; restore role: `kms:Decrypt`; bucket policy denies `s3:PutObject` without `x-amz-server-side-encryption: aws:kms` |
| Audit logs | `aws_cloudwatch_log_group.audit` (and S3 archive `aws_s3_bucket.audit_logs`) | CloudWatch Logs KMS encryption; S3 SSE-KMS | `alias/vaccichain-<env>-audit` | Security team (Security lead) | Automatic, 365 days | CloudWatch Logs service principal via key policy; auditors: `kms:Decrypt` read-only; application roles: write-only (`logs:PutLogEvents`), no decrypt |
| Secrets-bearing storage | AWS Secrets Manager secrets `vaccichain/<env>/*` | Secrets Manager encryption with CMK | `alias/vaccichain-<env>-secrets` | Security team (Security lead) | Automatic, 365 days (secret values rotated quarterly, see above) | ECS task role: `secretsmanager:GetSecretValue` + `kms:Decrypt` scoped to `vaccichain/<env>/*`; key policy denies decrypt to all other principals |

**Key ownership and lifecycle rules:**

- **One CMK per layer per environment.** Staging and production never share a key; production keys live in the production account only.
- **Key administrators** are limited to the owning team's break-glass role. Application roles are key *users* only and never hold `kms:PutKeyPolicy`, `kms:ScheduleKeyDeletion`, or `kms:CreateGrant`.
- **Key policies** must not grant `kms:*` to `Principal: "*"` and must not grant access to the account root without a `kms:ViaService` condition.
- **Deletion protection** (`deletion_window_in_days = 30` and `enable_key_rotation = true`) is mandatory in production.
- **Rotation**: automatic annual KMS rotation for all CMKs; secret values (JWT_SECRET, Stellar keys) rotate quarterly per the rotation section above.
- **Verification**: `terraform plan` for production must show `storage_encrypted = true`, `kms_key_id` set on EFS/RDS/S3/Logs/Secrets, and `aws:kms` server-side encryption on every bucket. The infrastructure test suite asserts these properties and rejects any unencrypted production storage or backup resource.

## Security Best Practices

- **Never log secrets**: Ensure logging middleware redacts sensitive values
- **Minimal permissions**: Grant IAM/Vault roles only necessary permissions
- **Audit trails**: Enable CloudTrail (AWS) or audit logging (Vault)
- **Encryption in transit**: Use TLS for all secret retrieval
- **Encryption at rest**: Enable customer-managed KMS encryption for database volumes, backups, audit logs, and Secrets Manager/Vault storage (see [Encryption at Rest](#encryption-at-rest))
- **Access control**: Restrict who can view/modify secrets
- **Rotation schedule**: Rotate JWT_SECRET and keys quarterly

## Verification

To verify secrets are not exposed:

```bash
# Check no secrets in docker inspect
docker inspect vaccichain-backend | grep -i secret

# Check no secrets in environment
docker exec vaccichain-backend env | grep -E 'SECRET|KEY'

# Check no secrets in logs
docker logs vaccichain-backend | grep -E 'SECRET|KEY'

# Check no state credentials or hardcoded backend values in Terraform files
grep -rE 'access_key|secret_key|token|bucket\s*=' --include='*.tf' --include='*.tfvars' .
```

All should return empty results (the Terraform check should only match non-secret backend config files that are intentionally uncommitted).

## Troubleshooting

**Secrets not loading:**
- Verify IAM/Vault permissions
- Check secret name and path match configuration
- Review container logs for auth errors

**Stale secrets after rotation:**
- Force container restart
- Verify new secret value in Secrets Manager/Vault
- Check container startup logs

## References

- [AWS Secrets Manager](https://docs.aws.amazon.com/secretsmanager/)
- [HashiCorp Vault](https://www.vaultproject.io/docs)
- [ECS Secrets Integration](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/specifying-sensitive-data.html)
- [Terraform Backend Configuration](https://developer.hashicorp.com/terraform/language/backend)
- [Terraform Partial Configuration](https://developer.hashicorp.com/terraform/language/backend#partial-configuration)
