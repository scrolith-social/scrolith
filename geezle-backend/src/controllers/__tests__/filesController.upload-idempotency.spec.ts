const mockRows = new Map<string, any>();
const mockUploadBuffer = jest.fn();

jest.mock('../../utils/prismaClient', () => ({
  __esModule: true,
  default: {
    file: {
      findUnique: jest.fn(async ({ where }: any) => mockRows.get(where.id) || null),
      create: jest.fn(async ({ data }: any) => {
        if (mockRows.has(data.id)) throw Object.assign(new Error('unique constraint'), { code: 'P2002' });
        const row = { ...data, createdAt: data.createdAt || new Date(), ownerRole: 'FREELANCER' };
        mockRows.set(data.id, row);
        return row;
      })
    }
  }
}));

jest.mock('../../services/storage/databaseStorage', () => ({
  databaseStorageExistsByName: jest.fn().mockResolvedValue(true),
  uploadBufferToDatabaseStorage: (...args: any[]) => mockUploadBuffer(...args),
  deleteDatabaseStorageByName: jest.fn().mockResolvedValue(undefined),
  downloadDatabaseStorageBufferByName: jest.fn(),
  getDatabaseStorageMetadataByName: jest.fn()
}));

jest.mock('../../services/media/mediaProcessing.enqueue', () => ({
  enqueueMediaProcessingSafe: jest.fn().mockResolvedValue(undefined)
}));

import prisma from '../../utils/prismaClient';
import { databaseStorageExistsByName, deleteDatabaseStorageByName } from '../../services/storage/databaseStorage';
import { persistUploadedFile } from '../filesController';

const requestKey = '123e4567-e89b-42d3-a456-426614174000';
const image = (byte: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, byte]);

const request = (key = requestKey) => ({
  body: { category: 'portfolio', visibility: 'PUBLIC' },
  protocol: 'https',
  headers: { host: 'api.synthetic.invalid' },
  get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined
}) as any;

const persist = (buffer: Buffer, key = requestKey, userId = 'synthetic-user') => persistUploadedFile({
  req: request(key),
  file: { buffer, size: buffer.length, mimetype: 'image/png', originalname: 'synthetic.png', filename: 'temporary.png' } as any,
  userId,
  ownerRole: 'FREELANCER' as any
});

describe('generic image upload idempotency persistence', () => {
  const originalDriver = process.env.UPLOAD_DRIVER;

  beforeEach(() => {
    mockRows.clear();
    jest.clearAllMocks();
    mockUploadBuffer.mockResolvedValue(undefined);
    process.env.UPLOAD_DRIVER = 'database_storage';
    (prisma.file.findUnique as jest.Mock).mockImplementation(async ({ where }: any) => mockRows.get(where.id) || null);
    (prisma.file.create as jest.Mock).mockImplementation(async ({ data }: any) => {
      if (mockRows.has(data.id)) throw Object.assign(new Error('unique constraint'), { code: 'P2002' });
      const row = { ...data, createdAt: data.createdAt || new Date(), ownerRole: 'FREELANCER' };
      mockRows.set(data.id, row);
      return row;
    });
  });

  afterAll(() => {
    if (originalDriver === undefined) delete process.env.UPLOAD_DRIVER;
    else process.env.UPLOAD_DRIVER = originalDriver;
  });

  test('a retry returns the existing persisted image without another object or File row', async () => {
    const first = await persist(image(1));
    const second = await persist(image(1));
    expect(second.id).toBe(first.id);
    expect(mockRows.size).toBe(1);
    expect(prisma.file.create).toHaveBeenCalledTimes(1);
    expect(mockUploadBuffer).toHaveBeenCalledTimes(1);
  });

  test('the same key with different bytes conflicts before storage or database writes', async () => {
    await persist(image(1));
    await expect(persist(image(2))).rejects.toMatchObject({ code: 'UPLOAD_IDEMPOTENCY_CONFLICT', status: 409 });
    expect(mockRows.size).toBe(1);
    expect(prisma.file.create).toHaveBeenCalledTimes(1);
    expect(mockUploadBuffer).toHaveBeenCalledTimes(1);
  });

  test('concurrent identical retries converge on one file row and do not delete the winner object', async () => {
    const results = await Promise.all([persist(image(3)), persist(image(3))]);
    expect(results[0].id).toBe(results[1].id);
    expect(mockRows.size).toBe(1);
    expect(prisma.file.create).toHaveBeenCalledTimes(2);
    expect(mockUploadBuffer).toHaveBeenCalledTimes(2);
  });

  test('retry-safe writes require an authenticated owner', async () => {
    await expect(persist(image(4), requestKey, '')).rejects.toMatchObject({ code: 'UPLOAD_AUTH_REQUIRED', status: 401 });
    expect(mockUploadBuffer).not.toHaveBeenCalled();
    expect(mockRows.size).toBe(0);
  });

  test('a failed storage verification removes the unclaimed deterministic object and permits a safe retry', async () => {
    (databaseStorageExistsByName as jest.Mock).mockResolvedValueOnce(false);
    await expect(persist(image(5))).rejects.toThrow('Database storage verification failed');
    const failedObjectKey = mockUploadBuffer.mock.calls[0][0].fileName;
    expect(deleteDatabaseStorageByName).toHaveBeenCalledWith(failedObjectKey);
    expect(prisma.file.create).not.toHaveBeenCalled();

    const retried = await persist(image(5));
    expect(retried.id).toMatch(/^upload_[a-f0-9]{64}$/);
    expect(mockRows.size).toBe(1);
    expect(mockUploadBuffer).toHaveBeenCalledTimes(2);
  });

  test('preserves the object when File row commit status cannot be checked', async () => {
    (prisma.file.findUnique as jest.Mock)
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('synthetic lookup outage'));
    (prisma.file.create as jest.Mock).mockImplementationOnce(async ({ data }: any) => {
      const committed = { ...data, createdAt: new Date(), ownerRole: 'FREELANCER' };
      mockRows.set(data.id, committed);
      throw new Error('synthetic lost response after commit');
    });

    await expect(persist(image(6))).rejects.toThrow('synthetic lost response after commit');
    expect(mockRows.size).toBe(1);
    expect(deleteDatabaseStorageByName).not.toHaveBeenCalled();
  });
});
