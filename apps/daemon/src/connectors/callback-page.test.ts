import { describe, expect, it } from 'vitest';
import { CALLBACK_PAGE_CSP, callbackPage } from './callback-page';

describe('callbackPage', () => {
  it('names the provider on success and says Yuri is still finishing', () => {
    const html = callbackPage('success', 'Google');
    expect(html).toContain('Signed in to Google');
    expect(html).toContain('Yuri is finishing the connection');
  });

  it('has a page for every outcome', () => {
    expect(callbackPage('cancelled', 'Slack')).toContain('Sign-in cancelled');
    expect(callbackPage('expired')).toContain('This sign-in link expired');
    expect(callbackPage('failed', 'Notion')).toContain('Sign-in didn’t finish');
  });

  it('escapes a custom connector name', () => {
    const html = callbackPage('success', '<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('loads nothing and runs nothing', () => {
    for (const kind of ['success', 'cancelled', 'expired', 'failed'] as const) {
      const html = callbackPage(kind, 'Google');
      expect(html).not.toMatch(/<script|<link|https?:\/\//i);
    }
    expect(CALLBACK_PAGE_CSP).toContain("default-src 'none'");
  });
});
