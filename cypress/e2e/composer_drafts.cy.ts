const syntheticUser = (id: string) => ({
  id,
  email: `${id}@example.invalid`,
  name: `Synthetic ${id}`,
  username: id,
  role: 'freelancer',
});

function visitAs(userId: string, seed?: (win: Window) => void) {
  const user = syntheticUser(userId);
  cy.intercept('GET', '**/auth/me', {
    statusCode: 200,
    body: { success: true, data: user },
  });
  cy.visit('/', {
    onBeforeLoad(win) {
      win.localStorage.setItem('token', 'synthetic-cypress-session');
      win.localStorage.setItem('user', JSON.stringify(user));
      seed?.(win);
    },
  });
}

const draftKey = (userId: string) => `scrolith.composer.draft.v1:${userId}:member-home:user`;

describe('member-home composer draft persistence', () => {
  it('saves on close, restores after a full page reload, and deletes the draft on discard', () => {
    visitAs('composer-synthetic-a');
    cy.contains('button', 'Start a post').should('be.visible').click();
    cy.get('[role="dialog"] textarea').first().should('be.visible').type('Synthetic draft survives reload');
    cy.contains('[role="dialog"] button', 'Cancel').click();
    cy.get('[role="dialog"]').should('not.exist');

    cy.reload();
    cy.contains('button', 'Start a post').should('be.visible').click();
    cy.get('[role="dialog"] textarea').first().should('have.value', 'Synthetic draft survives reload');
    cy.contains('Restored your unfinished draft from this session.').should('be.visible');
    cy.get('[role="dialog"]').find('button').contains('Discard draft').click();
    cy.contains('Draft discarded.').should('be.visible');
    cy.window().its('sessionStorage').invoke('getItem', draftKey('composer-synthetic-a')).should('be.null');
  });

  it('does not restore another account’s session draft', () => {
    visitAs('composer-synthetic-a');
    cy.contains('button', 'Start a post').click();
    cy.get('[role="dialog"] textarea').first().type('Account A private draft');
    cy.contains('[role="dialog"] button', 'Cancel').click();

    visitAs('composer-synthetic-b');
    cy.contains('button', 'Start a post').click();
    cy.get('[role="dialog"] textarea').first().should('have.value', '');
    cy.contains('Restored your unfinished draft from this session.').should('not.exist');
  });

  it('ignores malformed, stale-version, and empty stored values', () => {
    const key = draftKey('composer-synthetic-invalid');
    visitAs('composer-synthetic-invalid', (win) => {
      win.sessionStorage.setItem(key, '{malformed');
    });
    cy.contains('button', 'Start a post').click();
    cy.get('[role="dialog"] textarea').first().should('have.value', '');
    cy.contains('Restored your unfinished draft from this session.').should('not.exist');
    cy.contains('[role="dialog"] button', 'Cancel').click();

    cy.window().then((win) => {
      win.sessionStorage.setItem(key, JSON.stringify({ version: 99, content: 'stale version' }));
    });
    cy.contains('button', 'Start a post').click();
    cy.get('[role="dialog"] textarea').first().should('have.value', '');
    cy.contains('Restored your unfinished draft from this session.').should('not.exist');
  });
});
