jest.mock('../../../utils/prismaClient', () => ({
  __esModule: true,
  default: {
    kYCDocument: {
      create: jest.fn(),
      update: jest.fn()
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
  moveToRejectedNamespace: jest.fn(),
  sha256Hex: jest.fn().mockReturnValue('b'.repeat(64))
}));

import prisma from '../../../utils/prismaClient';
import { scanBufferWithClamAv } from '../kyc.clamav.service';
import { moveToRejectedNamespace, promoteKycObject, uploadKycObject } from '../kyc.storage.service';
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
      status: 'pending'
    });
    (prisma.kYCDocument.update as jest.Mock).mockResolvedValue({
      id: 'synthetic-kyc-document',
      status: 'pending'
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
    expect(promoteKycObject).not.toHaveBeenCalled();
    expect(moveToRejectedNamespace).not.toHaveBeenCalled();
  });

  test('infected content is rejected and never written to quarantine or rejected storage', async () => {
    (scanBufferWithClamAv as jest.Mock).mockResolvedValue({
      clean: false,
      infected: true,
      unavailable: false,
      engine: 'clamav',
      rawStatus: 'INFECTED',
      signature: 'Eicar-Test-Signature'
    });

    await expect(processKycSecureUpload({
      userId: 'synthetic-user',
      documentType: 'identity-document',
      buffer: Buffer.from('%PDF-1.4\nsynthetic EICAR fixture\n%%EOF\n'),
      claimedMime: 'application/pdf',
      originalName: 'synthetic-eicar.pdf'
    })).rejects.toMatchObject({ code: 'MALWARE_DETECTED', status: 422 });

    expect(uploadKycObject).not.toHaveBeenCalled();
    expect(prisma.kYCDocument.create).not.toHaveBeenCalled();
    expect(prisma.kYCDocument.update).not.toHaveBeenCalled();
    expect(moveToRejectedNamespace).not.toHaveBeenCalled();
    expect(promoteKycObject).not.toHaveBeenCalled();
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
    (prisma.kYCDocument.create as jest.Mock).mockResolvedValue({
      id: 'synthetic-kyc-document',
      type: 'identity-document',
      status: 'pending'
    });
    (promoteKycObject as jest.Mock).mockResolvedValue({
      objectKey: 'kyc/clean/synthetic-object'
    });
    (prisma.kYCDocument.update as jest.Mock).mockResolvedValue({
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
  });
});
