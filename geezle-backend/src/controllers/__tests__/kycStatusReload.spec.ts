jest.mock('../../utils/prismaClient', () => ({
  __esModule: true,
  default: {
    kYCSubmission: { findFirst: jest.fn() },
    kYCDocument: { findMany: jest.fn() }
  }
}));

jest.mock('../../services/systemMessaging', () => ({ sendSystemMessage: jest.fn() }));
jest.mock('../../utils/realtime', () => ({ __esModule: true, default: { emit: jest.fn() } }));
jest.mock('../../services/kyc/kyc.audit.service', () => ({
  writeKycAuditEvent: jest.fn(),
  createKycCorrelationId: jest.fn(() => 'synthetic-correlation')
}));
jest.mock('../../services/kyc/kyc.decision.service', () => ({
  applyKycDecision: jest.fn(),
  KycDecisionError: class KycDecisionError extends Error {}
}));
jest.mock('../../services/kyc/kyc.upload.service', () => ({
  processKycSecureUpload: jest.fn(),
  assertAttachableKycDocument: jest.fn()
}));
jest.mock('../../services/kyc/kyc.storage.service', () => ({
  createKycSignedReadUrl: jest.fn(),
  createKycReadStream: jest.fn(),
  downloadKycObject: jest.fn()
}));

import prisma from '../../utils/prismaClient';
import { getKycStatus } from '../kyc.controller';

describe('KYC status reload after secure upload', () => {
  test('returns persisted clean unattached documents but excludes in-progress upload reservations', async () => {
    (prisma.kYCSubmission.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.kYCDocument.findMany as jest.Mock).mockResolvedValue([{
      id: 'synthetic-document-id',
      userId: 'synthetic-user-id',
      type: 'passport',
      fileId: 'kycobj_synthetic',
      fileUrl: '',
      status: 'under_review',
      purpose: 'kyc',
      storageClass: 'KYC_PRIVATE',
      objectKey: 'kyc/clean/synthetic-object',
      quarantineStatus: 'CLEAN',
      scanStatus: 'CLEAN',
      contentType: 'image/jpeg',
      sizeBytes: 128,
      metadataStripped: true,
      uploadedAt: new Date('2026-12-01T00:00:00Z')
    }]);

    const response: any = { json: jest.fn() };
    await getKycStatus({ user: { id: 'synthetic-user-id' } } as any, response);

    expect(prisma.kYCDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: 'synthetic-user-id',
        submissionId: null,
        status: { not: 'uploading' },
        OR: [{ quarantineStatus: 'CLEAN' }, { scanStatus: 'CLEAN' }],
        NOT: { status: 'rejected' }
      })
    }));
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      data: expect.objectContaining({
        pendingDocuments: [expect.objectContaining({
          id: 'synthetic-document-id',
          status: 'under_review',
          secure_view: true,
          file_url: null
        })]
      })
    }));
  });
});
