# ScanDesk Security Specification (Phase 0)

## 1. Data Invariants
1. A user profile at `/users/{userId}/private/profile` may only be read, created, or updated by `request.auth.uid == userId` with a verified email.
2. A synced document at `/cloudDocuments/{docId}` must always have `ownerId == request.auth.uid`, valid `docId`, bounded `pages` (`1 <= size <= 10`), valid `category`, and immutable `ownerId` / `createdAt`.
3. List queries against `/cloudDocuments` must strictly filter by `resource.data.ownerId == request.auth.uid`.
4. Shareable links at `/sharedLinks/{shareId}` contain zero user PII (`email`, `phone`, etc.), allow `get` by exact `shareId` only when un-expired (`expiresAtMs > request.time.toMillis()`), and restrict `list`, `create`, `delete` strictly to `ownerId == request.auth.uid`.
5. All writes enforce `keys().hasAll(...)` and `keys().hasOnly(...)` / `affectedKeys().hasOnly(...)` and validate server timestamps (`request.time`).

## 2. The Dirty Dozen Adversarial Payloads
1. Unauthenticated write to `/cloudDocuments/doc1` -> `PERMISSION_DENIED`
2. Unverified email write (`email_verified: false`) to `/cloudDocuments/doc1` -> `PERMISSION_DENIED`
3. Identity spoofing (`ownerId: "victim_uid"`) on create -> `PERMISSION_DENIED`
4. Ghost field injection (`isAdmin: true` or `shadowField: 1`) on create -> `PERMISSION_DENIED`
5. Cross-user document read/get (`uid !== resource.data.ownerId`) -> `PERMISSION_DENIED`
6. Unscoped collection list query on `/cloudDocuments` without `ownerId == auth.uid` -> `PERMISSION_DENIED`
7. Oversized `docId` (> 128 chars or invalid characters) -> `PERMISSION_DENIED`
8. Mutating immutable `ownerId` or `createdAt` during update -> `PERMISSION_DENIED`
9. Updating `/cloudDocuments` with client-forged `updatedAt` instead of `request.time` -> `PERMISSION_DENIED`
10. Unbounded array injection (`pages.size() > 10` or non-map first element) -> `PERMISSION_DENIED`
11. Reading another user's PII at `/users/other_uid/private/profile` -> `PERMISSION_DENIED`
12. Listing all `/sharedLinks` by another user or expired share `get` -> `PERMISSION_DENIED`
