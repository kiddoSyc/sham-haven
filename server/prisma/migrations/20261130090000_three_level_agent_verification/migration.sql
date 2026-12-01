-- Three-level agent verification foundation. This migration is additive.
CREATE TYPE "AgentVerificationLevel" AS ENUM ('LEVEL_1', 'LEVEL_2', 'LEVEL_3');
CREATE TYPE "AgentDocumentType" AS ENUM ('NIN_DOCUMENT', 'NIN_SELFIE', 'VIDEO_SELFIE', 'ADDRESS_PROOF', 'CAC_CERTIFICATE', 'DEAL_PROOF_ONE', 'DEAL_PROOF_TWO', 'LANDLORD_REFERENCE', 'OFFICE_PHOTO', 'OTHER_SUPPORTING');
CREATE TYPE "AgentDocumentStatus" AS ENUM ('UPLOADED', 'APPROVED', 'REJECTED', 'REUPLOAD_REQUIRED');
CREATE TYPE "AgentPrivateStorageProvider" AS ENUM ('LOCAL_PRIVATE', 'CLOUDINARY_PRIVATE');
CREATE TYPE "AgentReviewDecision" AS ENUM ('APPROVED', 'REJECTED', 'NEEDS_CHANGES', 'REVOKED');
CREATE TYPE "AgentContactChannel" AS ENUM ('EMAIL', 'PHONE');
CREATE TYPE "AgentConsentType" AS ENUM ('TERMS_OF_SERVICE', 'PRIVACY_POLICY');
CREATE TYPE "AgentTrustEvidenceType" AS ENUM ('PREVIOUS_DEAL', 'LANDLORD_REFERENCE', 'OFFICE_ADDRESS', 'OFFICE_PHOTO');

ALTER TABLE "AgentProfile"
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "level1Status" "VerificationStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
  ADD COLUMN "level2Status" "VerificationStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
  ADD COLUMN "level3Status" "VerificationStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
  ADD COLUMN "legalName" TEXT,
  ADD COLUMN "operatingState" TEXT,
  ADD COLUMN "operatingCity" TEXT,
  ADD COLUMN "profilePhotoUrl" TEXT,
  ADD COLUMN "phoneVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "emailVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "termsAcceptedAt" TIMESTAMP(3),
  ADD COLUMN "termsVersion" TEXT,
  ADD COLUMN "privacyAcceptedAt" TIMESTAMP(3),
  ADD COLUMN "privacyVersion" TEXT,
  ADD COLUMN "ninEncrypted" TEXT,
  ADD COLUMN "ninLast4" TEXT,
  ADD COLUMN "ninLookupHash" TEXT,
  ADD COLUMN "bankAccountHolderName" TEXT,
  ADD COLUMN "isRegisteredCompany" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "guarantorName" TEXT,
  ADD COLUMN "guarantorPhone" TEXT,
  ADD COLUMN "guarantorRelationship" TEXT,
  ADD COLUMN "level2SubmittedAt" TIMESTAMP(3),
  ADD COLUMN "level3SubmittedAt" TIMESTAMP(3),
  ADD COLUMN "trustedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "AgentProfile_ninLookupHash_key" ON "AgentProfile"("ninLookupHash");
CREATE INDEX "AgentProfile_level1Status_level2Status_level3Status_idx" ON "AgentProfile"("level1Status", "level2Status", "level3Status");

-- Existing agents must complete the new Level 2 identity review before their listings remain public.
UPDATE "Property" AS property
SET "status" = 'PAUSED'
FROM "User" AS owner
WHERE property."ownerId" = owner."id"
  AND owner."role" = 'AGENT'
  AND property."status" = 'PUBLISHED'
  AND NOT EXISTS (
    SELECT 1 FROM "AgentProfile" AS agent
    WHERE agent."userId" = owner."id"
      AND agent."level2Status" = 'APPROVED'
  );

CREATE TABLE "AgentVerificationDocument" (
  "id" TEXT NOT NULL,
  "profileId" TEXT NOT NULL,
  "level" "AgentVerificationLevel" NOT NULL,
  "type" "AgentDocumentType" NOT NULL,
  "status" "AgentDocumentStatus" NOT NULL DEFAULT 'UPLOADED',
  "storageProvider" "AgentPrivateStorageProvider" NOT NULL,
  "storageKey" TEXT NOT NULL,
  "originalName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "checksumSha256" TEXT,
  "reviewNote" TEXT,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentVerificationDocument_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AgentVerificationDocument_storageKey_key" ON "AgentVerificationDocument"("storageKey");
CREATE INDEX "AgentVerificationDocument_profileId_level_status_idx" ON "AgentVerificationDocument"("profileId", "level", "status");
CREATE INDEX "AgentVerificationDocument_profileId_type_idx" ON "AgentVerificationDocument"("profileId", "type");
ALTER TABLE "AgentVerificationDocument" ADD CONSTRAINT "AgentVerificationDocument_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "AgentVerificationReview" (
  "id" TEXT NOT NULL,
  "profileId" TEXT NOT NULL,
  "reviewerId" TEXT NOT NULL,
  "level" "AgentVerificationLevel" NOT NULL,
  "decision" "AgentReviewDecision" NOT NULL,
  "note" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentVerificationReview_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AgentVerificationReview_profileId_level_createdAt_idx" ON "AgentVerificationReview"("profileId", "level", "createdAt");
CREATE INDEX "AgentVerificationReview_reviewerId_createdAt_idx" ON "AgentVerificationReview"("reviewerId", "createdAt");
ALTER TABLE "AgentVerificationReview" ADD CONSTRAINT "AgentVerificationReview_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentVerificationReview" ADD CONSTRAINT "AgentVerificationReview_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "AgentContactVerification" (
  "id" TEXT NOT NULL,
  "profileId" TEXT NOT NULL,
  "channel" "AgentContactChannel" NOT NULL,
  "destination" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "verifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentContactVerification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AgentContactVerification_profileId_channel_expiresAt_idx" ON "AgentContactVerification"("profileId", "channel", "expiresAt");
CREATE INDEX "AgentContactVerification_profileId_channel_codeHash_idx" ON "AgentContactVerification"("profileId", "channel", "codeHash");
ALTER TABLE "AgentContactVerification" ADD CONSTRAINT "AgentContactVerification_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "AgentConsent" (
  "id" TEXT NOT NULL,
  "profileId" TEXT NOT NULL,
  "type" "AgentConsentType" NOT NULL,
  "version" TEXT NOT NULL,
  "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  CONSTRAINT "AgentConsent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AgentConsent_profileId_type_acceptedAt_idx" ON "AgentConsent"("profileId", "type", "acceptedAt");
ALTER TABLE "AgentConsent" ADD CONSTRAINT "AgentConsent_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "AgentTrustEvidence" (
  "id" TEXT NOT NULL,
  "profileId" TEXT NOT NULL,
  "type" "AgentTrustEvidenceType" NOT NULL,
  "title" TEXT NOT NULL,
  "details" TEXT,
  "contactName" TEXT,
  "contactPhone" TEXT,
  "relationship" TEXT,
  "propertyLocation" TEXT,
  "transactionDate" TIMESTAMP(3),
  "documentId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentTrustEvidence_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AgentTrustEvidence_documentId_key" ON "AgentTrustEvidence"("documentId");
CREATE INDEX "AgentTrustEvidence_profileId_type_idx" ON "AgentTrustEvidence"("profileId", "type");
ALTER TABLE "AgentTrustEvidence" ADD CONSTRAINT "AgentTrustEvidence_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentTrustEvidence" ADD CONSTRAINT "AgentTrustEvidence_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "AgentVerificationDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;
