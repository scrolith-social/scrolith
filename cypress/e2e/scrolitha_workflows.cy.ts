describe('Scrolitha Workflows (Starter)', () => {
  const openSupportWidget = () => {
    cy.get('[data-testid="scrolitha-support-widget"]')
      .find('button[aria-label^="Open "]')
      .click();
    cy.get('[data-testid="scrolitha-support-widget"] [role="dialog"]').should('be.visible');
  };

  const stubAdminModuleReads = () => {
    const response = (data: unknown) => ({ statusCode: 200, body: { success: true, data } });
    cy.intercept('GET', '**/admin/scrolitha/config*', response({
      scope: 'admin', enabled: true, safeMode: false, requireConfirmationByDefault: true,
      lowRiskAutoExecute: false, denyListedTools: [], promptBlocklist: [],
      userRateLimitPerMinute: 30, adminActionCapPerMinute: 10, metadata: {}
    }));
    cy.intercept('GET', '**/admin/scrolitha/skills*', response([]));
    cy.intercept('GET', '**/admin/scrolitha/audit*', response({ items: [], nextCursor: null }));
    cy.intercept('GET', '**/admin/scrolitha/analytics*', response({ totals: {}, topTools: [] }));
    cy.intercept('GET', '**/admin/scrolitha/learning-insights*', response({}));
    cy.intercept('GET', '**/admin/scrolitha/chat-records*', response({ items: [], nextCursor: null }));
  };

  const bootstrapUser = (role: 'freelancer' | 'employer' | 'admin', beforeVisit?: () => void) => {
    cy.intercept('GET', '**/auth/me', {
      statusCode: 200,
      body: {
        success: true,
        data: {
          id: role === 'admin' ? 'admin_1' : 'user_1',
          email: `${role}@example.com`,
          name: role,
          username: role,
          role
        }
      }
    }).as('authMe');

    if (role === 'admin') stubAdminModuleReads();
    beforeVisit?.();

    cy.visit(role === 'admin' ? '/admin/dashboard' : '/', {
      onBeforeLoad(win) {
        win.localStorage.setItem('token', 'test-token');
        win.localStorage.setItem(
          'user',
          JSON.stringify({
            id: role === 'admin' ? 'admin_1' : 'user_1',
            email: `${role}@example.com`,
            name: role,
            username: role,
            role
          })
        );
      }
    });
  };

  it('1) opens Ask Scrolitha widget on member_home', () => {
    bootstrapUser('freelancer');
    openSupportWidget();
    cy.get('[data-testid="scrolitha-support-widget"] [role="dialog"]')
      .should('have.attr', 'aria-label', 'Scrolitha chat');
  });

  it('2) create gig via Scrolitha chat + execute', () => {
    bootstrapUser('freelancer', () => {
      cy.intercept('POST', '**/scrolitha/chat', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            conversationId: 'c_1',
            reply: 'I prepared one action: Create a gig draft.',
            suggestedActions: [
              {
                actionId: 'plan_create_gig',
                actionKey: 'create_gig',
                toolKey: 'CREATE_GIG',
                summary: 'Create a gig draft.',
                requiresConfirmation: true,
                paramsPreview: {}
              }
            ],
            needsConfirmation: true
          }
        }
      }).as('chatCreateGig');

      cy.intercept('POST', '**/scrolitha/execute', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            success: true,
            result: { gigId: 'gig_1', status: 'draft' },
            emittedEvents: ['scrolitha:action_completed', 'gigs:status_updated'],
            deepLink: '/freelancer/dashboard?tab=gigs'
          }
        }
      }).as('executeGig');
    });

    openSupportWidget();
    cy.get('[data-testid="scrolitha-support-widget"] input[aria-label="Ask Scrolitha a question..."]')
      .type('Create gig');
    cy.get('[data-testid="scrolitha-support-widget"] button[aria-label="Send message"]').click();
    cy.wait('@chatCreateGig');
    cy.contains('button', 'Execute').click();
    cy.wait('@executeGig');
  });

  it('3) upload file via Scrolitha flow', () => {
    bootstrapUser('freelancer', () => {
      cy.intercept('POST', '**/files/upload', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            id: 'file_1',
            name: 'sample.txt',
            mimeType: 'text/plain',
            type: 'document',
            size: 10,
            url: 'https://cdn.local/file_1'
          }
        }
      }).as('uploadFile');

      cy.intercept('POST', '**/scrolitha/chat', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            conversationId: 'c_2',
            reply: 'I prepared one action: Bind a file from Uploaded Files.',
            suggestedActions: [
              {
                actionId: 'plan_bind_file',
                actionKey: 'upload_file_to_library',
                toolKey: 'UPLOAD_FILE_TO_LIBRARY',
                summary: 'Bind a file from Uploaded Files.',
                requiresConfirmation: true,
                paramsPreview: {}
              }
            ],
            needsConfirmation: true
          }
        }
      }).as('chatBindFile');

      cy.intercept('POST', '**/scrolitha/execute', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            success: true,
            result: { fileId: 'file_1' },
            emittedEvents: ['scrolitha:action_completed']
          }
        }
      }).as('executeBindFile');
    });

    openSupportWidget();
    cy.get('[data-testid="scrolitha-support-widget"] input[type="file"]').selectFile({
      contents: Cypress.Buffer.from('sample content'),
      fileName: 'sample.txt',
      mimeType: 'text/plain'
    }, { force: true });

    cy.wait('@uploadFile');
    cy.wait('@chatBindFile');
    cy.wait('@executeBindFile');
  });

  it('4) generate project brief quick action', () => {
    bootstrapUser('employer', () => {
      cy.intercept('POST', '**/scrolitha/chat', { statusCode: 200, body: { success: true, data: { reply: 'Brief prompt received.' } } }).as('chatBrief');
    });
    openSupportWidget();
    cy.contains('button', 'Generate a structured project brief').click();
    cy.wait('@chatBrief');
  });

  it('5) reads Scrolitha history', () => {
    bootstrapUser('freelancer', () => {
      cy.intercept('GET', '**/scrolitha/history*', {
        statusCode: 200,
        body: {
          success: true,
          data: [
            {
              id: 'c_1',
              messages: [
                { id: 'm_1', sender: 'user', content: 'Create gig', createdAt: new Date().toISOString() },
                { id: 'm_2', sender: 'assistant', content: 'I prepared one action', createdAt: new Date().toISOString() }
              ]
            }
          ]
        }
      }).as('history');
    });

    openSupportWidget();
    cy.wait('@history');
  });

  it('6) admin can open Scrolitha module tab', () => {
    bootstrapUser('admin');
    cy.contains('button', 'Scrolitha').click();
    cy.contains('button', 'Console').should('be.visible');
  });

  it('7) admin updates Scrolitha policies', () => {
    bootstrapUser('admin', () => {
      cy.intercept('GET', '**/admin/scrolitha/config*', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            scope: 'admin', enabled: true, safeMode: false,
            requireConfirmationByDefault: true, lowRiskAutoExecute: false,
            denyListedTools: [], promptBlocklist: [],
            userRateLimitPerMinute: 30, adminActionCapPerMinute: 10, metadata: {}
          }
        }
      }).as('getConfig');
      cy.intercept('PUT', '**/admin/scrolitha/config', { statusCode: 200, body: { success: true, data: { scope: 'admin', enabled: true } } }).as('saveConfig');
    });

    cy.contains('button', 'Scrolitha').click();
    cy.contains('button', 'Policies & Security').click();
    cy.wait('@getConfig');
    cy.contains('button', 'Save Policies').click();
    cy.wait('@saveConfig');
  });

  it('8) admin approves application via Scrolitha with confirmation', () => {
    bootstrapUser('admin', () => {
      cy.intercept('POST', '**/admin/scrolitha/chat', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            conversationId: 'c_admin',
            reply: 'I prepared one action: Review a monetization application.',
            suggestedActions: [
              {
                actionId: 'plan_app_review',
                actionKey: 'review_monetization_application',
                toolKey: 'REVIEW_MONETIZATION_APPLICATION',
                summary: 'Review a monetization application.',
                requiresConfirmation: true,
                paramsPreview: {}
              }
            ],
            needsConfirmation: true
          }
        }
      }).as('adminChat');

      cy.intercept('POST', '**/admin/scrolitha/execute', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            success: true,
            result: { id: 'app_1', status: 'APPROVED' },
            emittedEvents: ['scrolitha:action_completed', 'notifications:new']
          }
        }
      }).as('adminExecute');
    });

    cy.contains('button', 'Scrolitha').click();
    cy.contains('button', 'Console').click();
    cy.get('textarea[placeholder*="Approve monetization application"]').type('Approve monetization application app_1');
    cy.contains('button', 'Send').click();
    cy.wait('@adminChat');

    cy.get('textarea[placeholder*="Optional params JSON"]').first().type('{"applicationId":"app_1","decision":"approve"}');
    cy.contains('button', 'Execute').click();
    cy.wait('@adminExecute');
  });

  it('9) isolated API proxy rejects an admin-only execution request', () => {
    bootstrapUser('freelancer');
    cy.request({
      method: 'POST',
      url: '/api/scrolitha/execute',
      failOnStatusCode: false,
      body: { actionId: 'admin_only_action', confirmed: true, params: {} }
    }).then((response) => {
      expect(response.status).to.eq(400);
      expect(response.body).to.deep.include({
        success: false,
        error: 'Tool scope mismatch.'
      });
    });
  });

  it('10) admin audit and analytics load from Scrolitha tab', () => {
    bootstrapUser('admin', () => {
      cy.intercept('GET', '**/admin/scrolitha/audit*', {
        statusCode: 200,
        body: {
          success: true,
          data: {
            items: [
              {
                id: 'audit_1', eventType: 'action_executed', toolKey: 'CREATE_GIG',
                resultStatus: 'ok', actorId: 'admin_1', actorRole: 'admin',
                createdAt: new Date().toISOString(), resultSummary: 'Completed.'
              }
            ],
            nextCursor: null
          }
        }
      }).as('audit');

      cy.intercept('GET', '**/admin/scrolitha/analytics', {
        statusCode: 200,
        body: { success: true, data: { totals: { conversations: 5, actions: 10, failureRate: 0, avgRating: 4.5, feedbackCount: 3, estimatedMinutesSaved: 20 }, topTools: [{ toolKey: 'CREATE_GIG', count: 3 }] } }
      }).as('analytics');
    });

    cy.contains('button', 'Scrolitha').click();
    cy.contains('button', 'Audit Logs').click();
    cy.wait('@audit');
    cy.contains('button', 'Analytics').click();
    cy.wait('@analytics');
  });
});
