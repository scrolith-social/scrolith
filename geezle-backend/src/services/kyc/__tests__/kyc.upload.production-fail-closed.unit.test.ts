jest.mock('../../../utils/prismaClient', () => ({
  __esModule: true,
  default: {
    kYCDocument: {
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn()
    }
  }
}));

jest.mock('../kyc.clamav.service', () => ({
  scanBufferWithClamAv: jest.fn()
}));

jest.mock('../kyc.audit.service', () => ({
  createKycCorrelationId: () => 'synthetic-correlation',
  writeKycAuditEvent: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../kyc.storage.service', () => ({
  uploadKycObject: jest.fn().mockResolvedValue({
    objectKey: 'kyc/quarantine/synthetic-object',
    sha256: 'a'.repeat(64)
  }),
  promoteKycObject: jest.fn(),
  deleteKycObject: jest.fn().mockResolvedValue(undefined),
  buildKycObjectKey: jest.fn((namespace, id) => `kyc/${namespace}/${id}`),
  moveToRejectedNamespace: jest.fn(),
  sha256Hex: jest.fn().mockReturnValue('b'.repeat(64))
}));

jest.mock('../kyc.upload-idempotency.service', () => ({
  validateKycUploadRequestId: jest.fn((value) => value || '123e4567-e89b-42d3-a456-426614174000'),
  createKycUploadObjectId: jest.fn(() => 'syntheticobjectid0000000000000000'),
  reserveKycUpload: jest.fn(),
  updateKycUploadWithLease: jest.fn(async ({ leaseUpdatedAt }) => new Date(leaseUpdatedAt.getTime() + 1)),
  ownsKycUploadLease: jest.fn().mockResolvedValue(true)
}));

import prisma from '../../../utils/prismaClient';
import { scanBufferWithClamAv } from '../kyc.clamav.service';
import { writeKycAuditEvent } from '../kyc.audit.service';
import { KYC_AUDIT_ACTIONS } from '../kyc.constants';
import { deleteKycObject, moveToRejectedNamespace, promoteKycObject, uploadKycObject } from '../kyc.storage.service';
import { ownsKycUploadLease, reserveKycUpload, updateKycUploadWithLease } from '../kyc.upload-idempotency.service';
import { processKycSecureUpload } from '../kyc.upload.service';

describe('production KYC upload persists bytes only after a clean scanner verdict', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'production';
    process.env.CLAMAV_MODE = 'fail_open';
    process.env.KYC_CLAMAV_FAIL_OPEN = 'true';
    (prisma.kYCDocument.create as jest.Mock).mockResolvedValue({
      id: 'synthetic-kyc-document',
      status: 'uploading',
      updatedAt: new Date()
    });
    (prisma.kYCDocument.update as jest.Mock).mockResolvedValue({
      id: 'synthetic-kyc-document',
      status: 'pending'
    });
    (prisma.kYCDocument.findUnique as jest.Mock).mockResolvedValue({
      id: 'synthetic-kyc-document',
      type: 'identity-document',
      status: 'pending',
      quarantineStatus: 'CLEAN',
      scanStatus: 'CLEAN',
      contentType: 'application/pdf',
      sizeBytes: 44n,
      metadataStripped: false,
      width: null,
      height: null
    });
    (reserveKycUpload as jest.Mock).mockResolvedValue({
      document: { id: 'synthetic-kyc-document', type: 'identity-document' },
      leaseUpdatedAt: new Date(),
      recoveredObjectKeys: [],
      replay: false
    });
    (uploadKycObject as jest.Mock).mockResolvedValue({
      objectKey: 'kyc/quarantine/synthetic-object',
      sha256: 'a'.repeat(64)
    });
    (scanBufferWithClamAv as jest.Mock).mockResolvedValue({
      clean: false,
      infected: false,
      unavailable: true,
      engine: 'clamav',
      rawStatus: 'UNAVAILABLE'
    });
  });

  afterAll(() => {
    process.env = { ...originalEnv };
  });

  test('scanner outage rejects before creating a document or persisting any object', async () => {
    const harmlessPdfFixture = Buffer.from('%PDF-1.4\nsynthetic test fixture\n%%EOF\n');

    await expect(
      processKycSecureUpload({
        userId: 'synthetic-user',
        documentType: 'identity-document',
        buffer: harmlessPdfFixture,
        claimedMime: 'application/pdf',
        originalName: 'synthetic.pdf'
      })
    ).rejects.toMatchObject({ code: 'SCANNER_UNAVAILABLE', status: 503 });

    expect(scanBufferWithClamAv).toHaveBeenCalledTimes(1);
    expect(uploadKycObject).not.toHaveBeenCalled();
    expect(prisma.kYCDocument.create).not.toHaveBeenCalled();
    expect(prisma.kYCDocument.update).not.toHaveBeenCalled();
    expect(reserveKycUpload).not.toHaveBeenCalled();
    expect(promoteKycObject).not.toHaveBeenCalled();
    expect(moveToRejectedNamespace).not.toHaveBeenCalled();
  });

  test('supported PDF with a controlled infected verdict is rejected before reservation, persistence, or clean-state audit', async () => {
    (scanBufferWithClamAv as jest.Mock).mockResolvedValue({
      clean: false,
      infected: true,
      unavailable: false,
      engine: 'clamav',
      rawStatus: 'INFECTED',
      signature: 'Eicar-Test-Signature'
    });

    const supportedPdfFixture = Buffer.from('%PDF-1.4\nsynthetic scanner-positive fixture\n%%EOF\n');
    await expect(processKycSecureUpload({
      userId: 'synthetic-user',
      documentType: 'identity-document',
      buffer: supportedPdfFixture,
      claimedMime: 'application/pdf',
      originalName: 'synthetic-eicar.pdf'
    })).rejects.toMatchObject({ code: 'MALWARE_DETECTED', status: 422 });

    expect(scanBufferWithClamAv).toHaveBeenCalledTimes(1);
    expect(scanBufferWithClamAv).toHaveBeenCalledWith(supportedPdfFixture);
    expect(reserveKycUpload).not.toHaveBeenCalled();
    expect(uploadKycObject).not.toHaveBeenCalled();
    expect(prisma.kYCDocument.create).not.toHaveBeenCalled();
    expect(prisma.kYCDocument.update).not.toHaveBeenCalled();
    expect(moveToRejectedNamespace).not.toHaveBeenCalled();
    expect(promoteKycObject).not.toHaveBeenCalled();

    const auditEvents = (writeKycAuditEvent as jest.Mock).mock.calls.map(([event]) => event);
    expect(auditEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: KYC_AUDIT_ACTIONS.MALWARE_SCAN_STARTED }),
      expect.objectContaining({ action: KYC_AUDIT_ACTIONS.MALWARE_DETECTED, resultingState: 'INFECTED', reasonCode: 'MALWARE_DETECTED' })
    ]));
    expect(auditEvents.some((event) => [KYC_AUDIT_ACTIONS.MALWARE_SCAN_COMPLETED, KYC_AUDIT_ACTIONS.FILE_PROMOTED_CLEAN].includes(event.action))).toBe(false);
    expect(auditEvents.some((event) => ['CLEAN', 'CLEAN_SCAN'].includes(event.resultingState))).toBe(false);
  });

  test('clean content follows the existing private quarantine, promotion, and document flow', async () => {
    (scanBufferWithClamAv as jest.Mock).mockResolvedValue({
      clean: true,
      infected: false,
      unavailable: false,
      engine: 'clamav',
      rawStatus: 'CLEAN',
      definitionVersion: 'synthetic-db'
    });
    (promoteKycObject as jest.Mock).mockResolvedValue({
      objectKey: 'kyc/clean/synthetic-object'
    });

    const result = await processKycSecureUpload({
      userId: 'synthetic-user',
      documentType: 'identity-document',
      buffer: Buffer.from('%PDF-1.4\nsynthetic clean fixture\n%%EOF\n'),
      claimedMime: 'application/pdf',
      originalName: 'synthetic.pdf'
    });

    expect(result).toMatchObject({
      documentId: 'synthetic-kyc-document',
      status: 'pending',
      quarantineStatus: 'CLEAN',
      scanStatus: 'CLEAN'
    });
    expect((scanBufferWithClamAv as jest.Mock).mock.invocationCallOrder[0])
      .toBeLessThan((uploadKycObject as jest.Mock).mock.invocationCallOrder[0]);
    expect(uploadKycObject).toHaveBeenCalledWith(expect.objectContaining({ namespace: 'quarantine' }));
    expect(promoteKycObject).toHaveBeenCalledTimes(1);
    expect(updateKycUploadWithLease).toHaveBeenCalledWith(expect.objectContaining({
      documentId: 'synthetic-kyc-document',
      data: expect.objectContaining({ status: 'pending', visibility: 'PRIVATE', fileUrl: '' })
    }));
    expect(JSON.stringify(result)).not.toMatch(/objectKey|fileUrl|signedUrl/i);
  });

  test('completed same-key retries return the existing private document without another storage write', async () => {
    (scanBufferWithClamAv as jest.Mock).mockResolvedValue({ clean: true, infected: false, unavailable: false, engine: 'clamav', rawStatus: 'CLEAN' });
    (reserveKycUpload as jest.Mock).mockResolvedValueOnce({
      document: { id: 'synthetic-kyc-document', type: 'identity-document', status: 'pending', quarantineStatus: 'CLEAN', scanStatus: 'CLEAN', contentType: 'application/pdf', sizeBytes: 44n },
      leaseUpdatedAt: new Date(), recoveredObjectKeys: [], replay: true
    });
    const result = await processKycSecureUpload({
      userId: 'synthetic-user', documentType: 'identity-document',
      uploadRequestId: '123e4567-e89b-42d3-a456-426614174000',
      buffer: Buffer.from('%PDF-1.4\nsynthetic fixture\n%%EOF\n'), claimedMime: 'application/pdf', originalName: 'synthetic.pdf'
    });
    expect(result).toMatchObject({ documentId: 'synthetic-kyc-document', replayed: true });
    expect(uploadKycObject).not.toHaveBeenCalled();
    expect(promoteKycObject).not.toHaveBeenCalled();
  });

  test('storage failure cleans deterministic private keys and records retryable state', async () => {
    (scanBufferWithClamAv as jest.Mock).mockResolvedValue({ clean: true, infected: false, unavailable: false, engine: 'clamav', rawStatus: 'CLEAN' });
    (uploadKycObject as jest.Mock).mockRejectedValueOnce(Object.assign(new Error('safe storage error'), { code: 'KYC_STORAGE_TIMEOUT' }));
    await expect(processKycSecureUpload({
      userId: 'synthetic-user', documentType: 'identity-document',
      uploadRequestId: '123e4567-e89b-42d3-a456-426614174000',
      buffer: Buffer.from('%PDF-1.4\nsynthetic fixture\n%%EOF\n'), claimedMime: 'application/pdf', originalName: 'synthetic.pdf'
    })).rejects.toMatchObject({ code: 'KYC_STORAGE_TIMEOUT' });
    expect(ownsKycUploadLease).toHaveBeenCalled();
    expect(deleteKycObject).toHaveBeenCalledWith(expect.stringMatching(/^kyc\/(clean|quarantine)\//));
    expect(updateKycUploadWithLease).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'rejected', rejectionReason: 'UPLOAD_RETRYABLE' })
    }));
  });
});
