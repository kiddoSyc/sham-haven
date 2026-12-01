# Sham Haven agent verification setup

The three-level verification routes require the following production configuration before identity documents can be accepted.

## 1. Persistent private document storage

Attach a Render persistent disk to the API service and mount it at `/var/data` (or another private mount path). Set:

```env
AGENT_PRIVATE_DOCUMENT_DIR=/var/data/agent-documents-private
```

Do not use a public Cloudinary folder or the public `/media/properties` directory for NIN slips, identity photos, video selfies, proof of address, guarantor references, or deal evidence. The application encrypts these documents with AES-256-GCM before writing them to the private directory.

## 2. Encryption key

Generate a 32-byte key locally:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Set the result as:

```env
AGENT_DOCUMENT_ENCRYPTION_KEY=<64 hexadecimal characters>
```

Back up this key in a secure password manager or secrets vault. Do not commit it to GitHub, put it in the frontend, or rotate it casually. Losing or changing the key without re-encrypting stored data makes existing NIN values and identity documents unreadable.

## 3. Email OTP through Resend

Create a Resend account, verify a sending domain, and create an API key. Set:

```env
RESEND_API_KEY=<Resend API key>
AGENT_VERIFICATION_FROM_EMAIL=Sham Haven <verification@your-verified-domain.com>
API_PUBLIC_URL=https://sham-haven-api.onrender.com
```

The sender address must belong to the verified domain in Resend. The API_PUBLIC_URL must be the public Render API origin; it is used to build the one-time email verification link. Level 1 profile photos use the existing Cloudinary configuration (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`) and are stored separately from private identity documents.

## 4. SMS OTP through Twilio

Create a Twilio account, obtain an Account SID and Auth Token, and configure an SMS-capable sender number for the destination countries you intend to support. Set:

```env
TWILIO_ACCOUNT_SID=<Twilio Account SID>
TWILIO_AUTH_TOKEN=<Twilio Auth Token>
TWILIO_FROM_NUMBER=+1XXXXXXXXXX
```

Twilio trial accounts may restrict delivery to verified recipient numbers. Test with a real, permitted Nigerian destination number before launch.

## 5. Database migration

The additive migration is:

`prisma/migrations/20261130090000_three_level_agent_verification/migration.sql`

Before applying it to production:

1. Back up the production database.
2. Review the SQL and confirm it matches the current Prisma schema.
3. Set all storage and OTP environment variables above in Render.
4. Make the migration folder available to the deployment, but do not start the new API code against the old schema. Run `npx prisma migrate deploy` from the `server` directory as a pre-deploy step (or manually before switching the service to the new release).
5. Run `npm run db:generate` and `npm run build`, then start the new API version.

Do not use `prisma migrate dev` or `prisma db push` as a production substitute for this migration.

## 6. Verification behavior

- Level 1 requires an email verification link, phone SMS OTP, a profile photo, legal name, operating state, and operating city, followed by admin approval.
- Level 2 requires an 11-digit NIN, NIN document, selfie holding the NIN, video selfie, proof of address, guarantor details, and a bank-account-holder name matching the approved legal name. CAC is required only for registered companies. The NIN is encrypted and a keyed lookup hash prevents duplicate NIN registration. The bank-account-holder check compares the name entered by the agent with their approved legal name; it does not independently query a bank or verify account ownership.
- Level 3 is optional and requires two deal proofs, a landlord reference, office address, and office photo. The gold Trusted Agent badge is only granted after admin approval.
- Level 2 approval is required before an agent can submit or relist properties. Level 3 is not required for listing. The migration pauses previously published agent listings until their owners complete the new Level 2 review; after approval, agents can republish those previously approved listings.
- Two distinct client reports against an agent or the agent's listings/conversations trigger automatic account suspension and pause published listings pending administrator investigation.
- Admin access to private identity documents and full NIN values is audit logged.

OTP delivery is not operational until the Resend and Twilio credentials are configured and tested. The application intentionally returns a configuration error rather than pretending a code was delivered.

## 7. Pre-launch test checklist

Run these checks in staging before applying the migration to production or announcing agent verification as live:

- Register a customer without legal consent fields; customer registration must still work.
- Attempt agent registration with each checkbox missing; the API must reject both cases. Register with both accepted and confirm two consent records and versions are stored.
- Request an email link and confirm that opening the link alone does not verify the address; pressing its confirmation button does. Confirm expired and reused links fail.
- Request phone OTP; test a wrong code, five-attempt lockout, expiry, resend throttling and a successful code.
- Submit Level 1 without each required contact check/profile photo; each incomplete attempt must fail. Confirm an administrator can approve, reject or request changes.
- Submit Level 2 with invalid file signatures, a duplicate NIN, a bank-holder name mismatch, missing guarantor details and a missing CAC certificate for a company; each must fail. Confirm valid documents are encrypted on disk and not available from public media URLs.
- Confirm agents cannot create, publish or relist properties before Level 2 approval. Confirm Level 3 is not required to publish.
- Submit Level 3 without both deal proofs, the landlord reference or office photo; each incomplete attempt must fail. Confirm the gold badge appears only after administrator approval.
- Confirm an ordinary user, another agent and a Support Admin cannot download private identity documents or reveal the full NIN. Confirm authorized Admin/Super Admin access is written to audit logs.
- File reports from one client across multiple listings/conversations; no suspension should occur until a second distinct client reports. Confirm the second distinct client report suspends the agent and pauses published listings.
- Test admin revocation, restoration, account suspension and account reactivation. Confirm reactivation does not automatically republish paused listings.
- Test backup and restore of the persistent private document disk and encryption key. A restored document must decrypt correctly.

A TypeScript syntax/transpilation check is not a substitute for the full Prisma validation, server build, client build, database migration test, or end-to-end tests above.
