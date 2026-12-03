jest.mock('../scrolitha.rollout', () => ({
  isCapabilityEnabled: jest.fn()
}));

jest.mock('../../scrolithaAi/consent', () => ({
  assertConsentForRequest: jest.fn()
}));

jest.mock('../scrolitha.platformIdentity', () => ({
  ensureScrolithaPlatformUser: jest.fn(),
  SCROLITHA_DISCLOSURE: '',
  SCROLITHA_PLATFORM_DISPLAY_NAME: 'Scrolitha',
  SCROLITHA_PLATFORM_USERNAME: 'scrolitha',
  SCROLITHA_SYSTEM_LABEL: 'Scrolitha'
}));

jest.mock('../../../utils/prismaClient', () => ({
  __esModule: true,
  default: {
    conversation: { findUnique: jest.fn() },
    directMessage: { findFirst: jest.fn() }
  }
}));

import { processScrolithaMessagingTurn } from '../scrolitha.messagingBridge';
import prisma from '../../../utils/prismaClient';

const rollout = jest.requireMock('../scrolitha.rollout') as {
  isCapabilityEnabled: jest.Mock;
};
const consent = jest.requireMock('../../scrolithaAi/consent') as {
  assertConsentForRequest: jest.Mock;
};
const platformIdentity = jest.requireMock('../scrolitha.platformIdentity') as {
  ensureScrolithaPlatformUser: jest.Mock;
};

describe('Scrolitha messaging private-content consent', () => {
  const userId = 'synthetic-consent-user';

  beforeEach(() => {
    jest.clearAllMocks();
    rollout.isCapabilityEnabled.mockResolvedValue(true);
  });

  it('stops before DM lookup or model routing when private-message consent is absent', async () => {
    consent.assertConsentForRequest.mockResolvedValue({
      allowed: false,
      reason: 'CONSENT_PRIVATE_CONTENT_DENIED',
      consent: {
        aiFeaturesEnabled: true,
        aiSuggestionsAllowed: true,
        privateMessageAnalysisAllowed: false
      }
    });

    const result = await processScrolithaMessagingTurn({
      userId,
      conversationId: 'synthetic-conversation',
      userText: 'synthetic private message',
      actor: { id: userId, role: 'freelancer' } as any
    });

    expect(result).toEqual({ skipped: true, reason: 'CONSENT_PRIVATE_CONTENT_DENIED' });
    expect(consent.assertConsentForRequest).toHaveBeenCalledWith({
      userId,
      capability: 'ASSISTANT_CHAT',
      privacyLevel: 'SENSITIVE'
    });
    expect(platformIdentity.ensureScrolithaPlatformUser).not.toHaveBeenCalled();
    expect(prisma.conversation.findUnique).not.toHaveBeenCalled();
    expect(prisma.directMessage.findFirst).not.toHaveBeenCalled();
  });

  it('continues to normal Scrolitha-DM validation for a consented account', async () => {
    consent.assertConsentForRequest.mockResolvedValue({
      allowed: true,
      consent: {
        aiFeaturesEnabled: true,
        aiSuggestionsAllowed: true,
        privateMessageAnalysisAllowed: true
      }
    });
    platformIdentity.ensureScrolithaPlatformUser.mockResolvedValue({ id: 'scrolitha-platform-user' });
    (prisma.conversation.findUnique as jest.Mock).mockResolvedValue(null);

    const result = await processScrolithaMessagingTurn({
      userId,
      conversationId: 'synthetic-conversation',
      userText: 'synthetic private message',
      actor: { id: userId, role: 'freelancer' } as any
    });

    expect(result).toEqual({ skipped: true, reason: 'not_direct' });
    expect(platformIdentity.ensureScrolithaPlatformUser).toHaveBeenCalledTimes(1);
    expect(prisma.conversation.findUnique).toHaveBeenCalledTimes(1);
  });
});
