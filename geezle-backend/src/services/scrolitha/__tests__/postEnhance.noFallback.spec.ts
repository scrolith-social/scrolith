const mockGoogleClient = jest.fn();
const mockOpenAiClient = jest.fn();

jest.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: (...args: any[]) => mockGoogleClient(...args)
}));

jest.mock('openai', () => ({
  __esModule: true,
  default: (...args: any[]) => mockOpenAiClient(...args)
}));

jest.mock('../../../utils/prismaClient', () => ({
  __esModule: true,
  default: { appSetting: { findUnique: jest.fn().mockResolvedValue({ data: {} }) } }
}));

jest.mock('../scrolitha.policy', () => ({
  ensureScrolithaConfig: jest.fn()
}));

jest.mock('../../scrolithaAi/usage', () => ({
  checkQuota: jest.fn().mockResolvedValue({ allowed: true }),
  estimateCostUsd: jest.fn(() => 0.001),
  getMaxAiRequestRuntimeMs: jest.fn(() => 30_000),
  recordUsage: jest.fn().mockResolvedValue({ withinLimits: true })
}));

import { generateScrolithaText } from '../scrolitha.ollama';
import { checkQuota, recordUsage } from '../../scrolithaAi/usage';

const mockCheckQuota = checkQuota as jest.Mock;
const mockRecordUsage = recordUsage as jest.Mock;

describe('user post enhancement provider routing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCheckQuota.mockResolvedValue({ allowed: true });
    mockRecordUsage.mockResolvedValue({ withinLimits: true });
  });

  it('fails closed without backup providers after Core returns HTTP 503, even when backup is allowed', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const originalGoogleKey = process.env.GOOGLE_API_KEY;
    const originalOpenAiKey = process.env.OPENAI_API_KEY;
    const originalFallback = process.env.SCROLITHA_GEMINI_FALLBACK;
    const originalProvider = process.env.SCROLITHA_PROVIDER;
    const originalCoreEndpoint = process.env.SCROLITHA_CORE_ENDPOINT;
    const originalCoreModel = process.env.SCROLITHA_CORE_MODEL;
    const originalSkipAuth = process.env.SCROLITHA_CORE_SKIP_AUTH;
    const originalLocalOnly = process.env.SCROLITHA_AI_LOCAL_ONLY;
    process.env.GOOGLE_API_KEY = 'synthetic-google-key-for-test';
    process.env.OPENAI_API_KEY = 'synthetic-openai-key-for-test';
    process.env.SCROLITHA_GEMINI_FALLBACK = 'true';
    process.env.SCROLITHA_PROVIDER = 'core';
    process.env.SCROLITHA_CORE_ENDPOINT = 'https://core.example.test';
    process.env.SCROLITHA_CORE_MODEL = 'qwen3:8b';
    process.env.SCROLITHA_CORE_SKIP_AUTH = 'true';
    process.env.SCROLITHA_AI_LOCAL_ONLY = 'false';
    fetchSpy.mockResolvedValue(new Response('Core unavailable', { status: 503 }));

    try {
      await expect(generateScrolithaText({
        scope: 'user',
        routeKey: 'post_enhance',
        systemPrompt: 'synthetic system prompt',
        userPrompt: 'synthetic draft'
    })).rejects.toMatchObject({
      message: 'Scrolitha Core is unavailable.',
      statusCode: 503,
      code: 'SCROLITHA_CORE_UNAVAILABLE'
    });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(mockGoogleClient).not.toHaveBeenCalled();
      expect(mockOpenAiClient).not.toHaveBeenCalled();
      expect(mockCheckQuota).toHaveBeenCalledTimes(1);
      expect(mockRecordUsage).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'OLLAMA',
        usageKnown: false,
        status: 'FAILED'
      }));
    } finally {
      if (originalGoogleKey === undefined) delete process.env.GOOGLE_API_KEY;
      else process.env.GOOGLE_API_KEY = originalGoogleKey;
      if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = originalOpenAiKey;
      if (originalFallback === undefined) delete process.env.SCROLITHA_GEMINI_FALLBACK;
      else process.env.SCROLITHA_GEMINI_FALLBACK = originalFallback;
      for (const [key, value] of [
        ['SCROLITHA_PROVIDER', originalProvider],
        ['SCROLITHA_CORE_ENDPOINT', originalCoreEndpoint],
        ['SCROLITHA_CORE_MODEL', originalCoreModel],
        ['SCROLITHA_CORE_SKIP_AUTH', originalSkipAuth],
        ['SCROLITHA_AI_LOCAL_ONLY', originalLocalOnly]
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fetchSpy.mockRestore();
    }
  });
});
