import { describe, it, expect } from 'vitest';
import { ErrorDeduper, isOpenableUrl, parseConnectorMessage, parseCustomManifest, connectorCallActivity, loggableToolArgs } from './daemon-glue';

describe('parseConnectorMessage', () => {
  it('accepts well-formed connector messages', () => {
    expect(parseConnectorMessage({ type: 'connector_connect', id: 'github', fields: { token: 'x' } }))
      .toEqual({ type: 'connector_connect', id: 'github', fields: { token: 'x' } });
    expect(parseConnectorMessage({ type: 'connector_connect', id: 'gmail' }))
      .toEqual({ type: 'connector_connect', id: 'gmail', fields: {} });
    expect(parseConnectorMessage({ type: 'connector_disconnect', id: 'github' }))
      .toEqual({ type: 'connector_disconnect', id: 'github' });
    expect(parseConnectorMessage({ type: 'connector_add_custom', manifest: { id: 'x' } }))
      .toEqual({ type: 'connector_add_custom', manifest: { id: 'x' } });
    expect(parseConnectorMessage({ type: 'connector_update_custom', id: 'x', manifest: { id: 'x' } }))
      .toEqual({ type: 'connector_update_custom', id: 'x', manifest: { id: 'x' } });
    expect(parseConnectorMessage({ type: 'connector_remove_custom', id: 'x' }))
      .toEqual({ type: 'connector_remove_custom', id: 'x' });
    expect(parseConnectorMessage({ type: 'connector_tool_mode', id: 'github', tool: 'list_issues', mode: 'free' }))
      .toEqual({ type: 'connector_tool_mode', id: 'github', tool: 'list_issues', mode: 'free' });
  });

  it('ignores malformed ones', () => {
    expect(parseConnectorMessage(null)).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_connect', id: 3 })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_connect', id: '' })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_connect', id: 'a', fields: { k: 1 } })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_connect', id: 'a', fields: { k: { nested: 'x' } } })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_connect', id: 'a', fields: ['x'] })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_disconnect' })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_tool_mode', id: 'a', tool: 't', mode: 'always' })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_tool_mode', id: 'a', tool: 5, mode: 'ask' })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_add_custom' })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_update_custom', id: 'x' })).toBeNull();
    expect(parseConnectorMessage({ type: 'connector_update_custom', manifest: {} })).toBeNull();
    expect(parseConnectorMessage({ type: 'something_else', id: 'a' })).toBeNull();
  });
});

describe('ErrorDeduper', () => {
  it('lets one report per key through per window', () => {
    let t = 0;
    const d = new ErrorDeduper(60 * 60_000, () => t);
    expect(d.shouldReport('github')).toBe(true);
    expect(d.shouldReport('github')).toBe(false);
    expect(d.shouldReport('gmail')).toBe(true);
    t = 60 * 60_000 - 1;
    expect(d.shouldReport('github')).toBe(false);
    t = 60 * 60_000;
    expect(d.shouldReport('github')).toBe(true);
  });
});

describe('isOpenableUrl', () => {
  it('only opens http(s) URLs', () => {
    expect(isOpenableUrl('https://accounts.google.com/o/oauth2/auth?x=1')).toBe(true);
    expect(isOpenableUrl('http://127.0.0.1:47823/x')).toBe(true);
    expect(isOpenableUrl('file:///etc/passwd')).toBe(false);
    expect(isOpenableUrl('-a Calculator')).toBe(false);
    expect(isOpenableUrl('javascript:alert(1)')).toBe(false);
    expect(isOpenableUrl('')).toBe(false);
  });
});

describe('parseCustomManifest', () => {
  it('parses JSON and passes unparseable text through for the hub to report', () => {
    expect(parseCustomManifest('{"id":"x"}')).toEqual({ id: 'x' });
    expect(parseCustomManifest('{oops')).toBe('{oops');
    expect(parseCustomManifest(undefined)).toBeUndefined();
  });
});

describe('connectorCallActivity', () => {
  it('records connector, tool, consumer and outcome', () => {
    expect(connectorCallActivity({ connectorId: 'gmail', tool: 'send_gmail_message', who: 'Claude Code', ok: false, outcome: 'not_approved' }, 'Gmail')).toEqual({
      kind: 'tool', status: 'failed', title: 'Gmail · send_gmail_message', detail: 'Claude Code · not approved on screen',
      debug: { facts: { connector: 'gmail', tool: 'send_gmail_message', who: 'Claude Code', outcome: 'not_approved' } },
    });
    expect(connectorCallActivity({ connectorId: 'github', tool: 'get_issue', who: 'Yuri', ok: true, outcome: 'ok' }).status).toBe('ok');
  });
  it('clips an agent-supplied unknown name', () => {
    const e = connectorCallActivity({ connectorId: 'x'.repeat(500), tool: 'y'.repeat(500), who: 'opencode', ok: false, outcome: 'unknown_tool' });
    expect(e.title.length).toBeLessThan(140);
  });
});

describe('loggableToolArgs', () => {
  it('keeps only the tool name of use_connected_tool', () => {
    expect(loggableToolArgs('use_connected_tool', { tool: 'gmail__send_gmail_message', arguments: '{"to":"p@x.com","body":"secret"}' }))
      .toEqual({ tool: 'gmail__send_gmail_message' });
    expect(loggableToolArgs('use_connected_tool', undefined)).toEqual({});
  });
  it('drops the arguments of a connector tool called directly by its hub name', () => {
    expect(loggableToolArgs('gmail__send_gmail_message', { to: 'p@x.com', body: 'secret' })).toEqual({});
  });
  it('leaves other tools alone', () => {
    expect(loggableToolArgs('think', { task: 't' })).toEqual({ task: 't' });
  });
});
