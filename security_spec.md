# NetWatch Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Credential Isolation**: Device documents (`devices/{id}`) MUST NEVER accept password, apiSecret, snmpCommunity, or token fields. Only the allowlisted non-secret schema keys are permitted.
2. **RBAC Read Gate**: Only authenticated users whose `users/{uid}` document has `role in ['admin', 'viewer']` (or the bootstrapped verified admin email) may read operational collections.
3. **RBAC Admin Write Gate**: Only authenticated `admin` users may create/update/delete `devices`, create `commands`, update `settings/main`, update `topology/main`, or append `audit` entries. `viewer` users are strictly read-only.
4. **Agent-Exclusive Telemetry**: Client SDKs MUST NEVER create, update, or delete documents in `deviceState`, `metrics/{deviceId}/points`, `clients`, `alerts`, `backups`, or `agentStatus`. The Python Local Agent uses a local Firebase Service Account and bypasses client rules.
5. **Command Integrity**: Clients creating a `commands/{id}` document must set `status == 'pending'`, `requestedBy == request.auth.uid`, `createdAt == request.time`, and reference an existing `devices/{deviceId}` document. Clients may never overwrite a command to `done` or `failed`.
6. **PII & Role Escalation Prevention**: `users/{uid}` can only be read by the owner or an `admin`. A user creating or updating their own profile cannot set or escalate `role` to `admin`.
7. **Immutable Audit Trail**: `audit/{id}` records are append-only for admins with `userId == request.auth.uid` and `ts == request.time`; updates and deletes are unconditionally denied.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Device Read**: Anonymous client attempts `get /devices/dev-core-1`.
2. **Viewer Device Creation**: User with `role: 'viewer'` attempts `create /devices/dev-rogue`.
3. **Credential Leakage / Shadow Field Injection**: Admin attempts `create /devices/dev-1` with extra field `password: "secret123"` or `snmpCommunity: "private"`.
4. **Client Telemetry Forgery**: Admin attempts `write /deviceState/dev-core-1` to spoof `status: "up"`.
5. **Client Metrics Injection**: Admin attempts `create /metrics/dev-core-1/points/1700000000` directly from browser.
6. **Alert Tampering / Deletion**: Admin or viewer attempts `delete /alerts/alert-1` or `create /alerts/fake-alert`.
7. **Command Status Shortcutting**: Admin attempts `create /commands/cmd-1` with `status: "done"` instead of `"pending"`.
8. **Command Identity Spoofing**: Admin attempts `create /commands/cmd-2` with `requestedBy: "another-uid"`.
9. **Orphaned Command Target**: Admin attempts `create /commands/cmd-3` referencing non-existent `deviceId: "ghost-device"`.
10. **Role Self-Escalation**: New user creates `/users/{uid}` with `role: "admin"`.
11. **PII Scraping**: Viewer attempts `get /users/{otherUid}` or `list /users`.
12. **Resource Poisoning (Oversized ID / String)**: Admin attempts `create /devices/{200-char-id}` or sets `name` > 100 chars.
