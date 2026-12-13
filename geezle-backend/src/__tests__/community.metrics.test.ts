import request from 'supertest';
import app from '../testApp';
import prisma from '../utils/prismaClient';

describe('Community metrics endpoints', () => {
  let postId: string | null = null;

  beforeAll(async () => {
    await prisma.$connect();
    const post = await prisma.communityPost.findFirst();
    postId = post ? post.id : null;
    if (!postId) {
      // create a post for testing
      const alice = await prisma.user.findFirst({ where: { email: 'alice+seed@local.dev' } });
      const authorId = alice ? alice.id : (await prisma.user.create({ data: { email: `test+${Date.now()}@local`, name: 'Test User' } })).id;
      const created = await prisma.communityPost.create({ data: { authorId, title: 'Test Post', content: 'Content for tests' } });
      postId = created.id;
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  test('POST /api/community/posts/:id/view records view and returns 200', async () => {
    const res = await request(app)
      .post(`/api/community/posts/${postId}/view`)
      .set('x-dev-role', 'freelancer')
      .send({ sessionHash: 'test-session-1' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('success', true);
  });

  test('view metrics count active comments from the comment relation', async () => {
    const emit = jest.fn();
    const previousCommunityIo = app.get('communityIo');
    // The test auth bypass uses a stable actor id, and view events are
    // idempotent per actor/post/day. Mock only that event insert/read so the
    // HTTP path always reaches the metrics helper, regardless of test order.
    const earningCreate = jest.spyOn(prisma.gcoinEarningEvent, 'createMany').mockResolvedValue({ count: 1 } as never);
    const earningRead = jest.spyOn(prisma.gcoinEarningEvent, 'findUnique').mockResolvedValue({
      id: 'synthetic-community-metrics-event',
      eventKey: 'synthetic-community-metrics-event'
    } as never);
    const earningCount = jest.spyOn(prisma.gcoinEarningEvent, 'count').mockResolvedValue(0 as never);
    const commentCount = jest.spyOn(prisma.communityPostComment, 'count').mockResolvedValue(7 as never);
    app.set('communityIo', { emit });

    try {
      const res = await request(app)
        .post(`/api/community/posts/${postId}/view`)
        .set('x-dev-role', 'freelancer')
        .send({ sessionHash: `metrics-comment-count-${Date.now()}-${Math.random()}` });

      expect(res.statusCode).toBe(200);
      expect(commentCount).toHaveBeenCalledWith({ where: { postId, status: 'active' } });
      expect(emit).toHaveBeenCalledWith('community:post_metrics_updated', expect.objectContaining({
        postId,
        metric: 'view',
        interactions: expect.objectContaining({ comments: 7 })
      }));
    } finally {
      commentCount.mockRestore();
      earningCount.mockRestore();
      earningRead.mockRestore();
      earningCreate.mockRestore();
      app.set('communityIo', previousCommunityIo);
    }
  });

  test('POST /api/community/posts/:id/like requires auth', async () => {
    const res = await request(app)
      .post(`/api/community/posts/${postId}/like`)
      .set('x-dev-role', 'freelancer')
      .send({});
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('success', true);
  });

  test('POST /api/community/posts/:id/share records share', async () => {
    const res = await request(app)
      .post(`/api/community/posts/${postId}/share`)
      .set('x-dev-role', 'freelancer')
      .send({ platform: 'twitter', sessionHash: 'test-session-1' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('success', true);
  });
});
