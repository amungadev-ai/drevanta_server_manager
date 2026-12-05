import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { ControlPlane } from '../control-plane.mjs';
import { ImapClient, SmtpClient, parseFetchBlocks } from '../mail.mjs';
import { authenticate } from '../security.mjs';
import { join } from 'node:path';

const testRoot = join(process.cwd(), 'var', 'tests');
async function plane() {
  const { mkdtemp } = await import('node:fs/promises');
  const directory = await mkdtemp(join(testRoot, 'mail-'));
  const instance = new ControlPlane({ directory, publicURL: 'https://panel.example.com', serverIP: '203.0.113.10' });
  await instance.initialize('owner', 'Fixture-password-for-tests-123');
  const login = await instance.login('owner', 'Fixture-password-for-tests-123');
  const actor = authenticate(instance.store, login.token);
  return { instance, actor, directory, async close() { instance.close(); await (await import('node:fs/promises')).rm(directory, { recursive: true, force: true }); } };
}
const context = (query = '') => ({ query: new URLSearchParams(query), idempotencyKey: 'mail-fixture-' + Math.random().toString(36).slice(2, 10) });

/* Scripted IMAP4rev1 server: speaks the exact byte sequences the zero-dependency
 * client must handle, including literals. */
function imapFixture(messages) {
  const server = createServer(socket => {
    socket.setEncoding('utf8');
    socket.write('* OK IMAP4rev1 Drevanta fixture ready\r\n');
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        const [id, ...rest] = line.split(' ');
        const command = rest.join(' ');
        if (!id) continue;
        if (/^LOGIN /.test(command)) socket.write(`${id} OK logged in\r\n`);
        else if (/^LIST /.test(command)) { socket.write('* LIST (\\HasNoChildren) "/" INBOX\r\n'); socket.write('* LIST (\\HasNoChildren) "/" Sent\r\n'); socket.write(`${id} OK LIST completed\r\n`); }
        else if (/^EXAMINE /.test(command)) { socket.write(`* ${messages.length} EXISTS\r\n* 1 UNSEEN\r\n${id} OK EXAMINE completed\r\n`); }
        else if (/^UID SEARCH /.test(command)) { socket.write('* SEARCH 5 7\r\n' + `${id} OK SEARCH completed\r\n`); }
        else if (/^UID FETCH \d+,(\d+) \(UID FLAGS/.test(command)) {
          for (const uid of [5, 7]) {
            const header = `Date: Tue, 1 Dec 2026 10:0${uid}:00 +0000\r\nFrom: Fixture Sender <sender@example.com>\r\nTo: hello@example.com\r\nSubject: =?utf-8?B?${Buffer.from('Fixture subject ' + uid).toString('base64')}?=\r\n\r\n`;
            socket.write(`* ${uid} FETCH (UID ${uid} FLAGS (\\Seen) INTERNALDATE "01-Dec-2026" BODY[HEADER.FIELDS (DATE FROM TO SUBJECT)] {${Buffer.byteLength(header)}}\r\n${header})\r\n`);
          }
          socket.write(`${id} OK FETCH completed\r\n`);
        }
        else if (/^UID FETCH (\d+) \(BODY\.PEEK\[\]\)/.test(command)) {
          const uid = Number(/^UID FETCH (\d+)/.exec(command)[1]);
          const body = messages[uid] || messages[5];
          socket.write(`* ${uid} FETCH (UID ${uid} BODY[] {${Buffer.byteLength(body)}}\r\n${body})\r\n${id} OK FETCH completed\r\n`);
        }
        else if (/^LOGOUT/.test(command)) { socket.write('* BYE fixture\r\n' + `${id} OK LOGOUT completed\r\n`); socket.end(); }
        else socket.write(`${id} BAD unknown\r\n`);
      }
    });
  });
  return { listen: () => new Promise(resolve => server.listen(0, '127.0.0.1', resolve)), port: () => server.address().port, close: () => new Promise(resolve => server.close(resolve)) };
}

function smtpFixture() {
  const seen = [];
  let authSeen = false, dataBody = '';
  const server = createServer(socket => {
    socket.setEncoding('utf8');
    socket.write('220 mail.example ESMTP fixture\r\n');
    let mode = 'command', buffer = '';
    socket.on('data', chunk => {
      if (mode === 'data') { dataBody += chunk; if (!dataBody.endsWith('\r\n.\r\n')) return; seen.push(dataBody.slice(0, -5)); socket.write('250 queued fixture\r\n'); mode = 'command'; dataBody = ''; return; }
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        if (/^EHLO/i.test(line)) { socket.write('250-mail.example\r\n250-SIZE 1000000\r\n250 AUTH PLAIN\r\n'); }
        else if (/^AUTH PLAIN/.test(line)) { authSeen = true; socket.write('235 authenticated\r\n'); }
        else if (/^MAIL FROM/i.test(line)) socket.write('250 sender ok\r\n');
        else if (/^RCPT TO/i.test(line)) socket.write('250 recipient ok\r\n');
        else if (/^DATA/i.test(line)) { mode = 'data'; dataBody = ''; socket.write('354 go ahead\r\n'); }
        else if (/^QUIT/i.test(line)) { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('502 unhandled fixture step\r\n');
      }
    });
  });
  return { listen: () => new Promise(resolve => server.listen(0, '127.0.0.1', resolve)), port: () => server.address().port, seen, wasAuthed: () => authSeen, close: () => new Promise(resolve => server.close(resolve)) };
}

const MULTIPART = 'From: Fixture Sender <sender@example.com>\r\nTo: hello@example.com\r\nSubject: Multipart fixture\r\nDate: Tue, 1 Dec 2026 11:00:00 +0000\r\nContent-Type: multipart/alternative; boundary="BOUND1"\r\n\r\n--BOUND1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPlain fixture body.\r\n--BOUND1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>HTML fixture body.</p>\r\n--BOUND1--\r\n';

test('the IMAP client parses literals, encoded headers and multipart bodies against a scripted server', async () => {
  const imap = imapFixture({ 5: MULTIPART, 7: 'From: b@example.com\r\nSubject: Plain single part\r\n\r\nSingle body.' });
  await imap.listen();
  try {
    const client = new ImapClient({ host: '127.0.0.1', port: imap.port(), secure: false, user: 'hello@example.com', password: 'fixture-pass' });
    await client.open(); await client.login();
    const folders = await client.folders();
    assert.deepEqual(folders.map(item => item.name), ['INBOX', 'Sent']);
    const uids = await client.search('INBOX', '', 10);
    assert.deepEqual(uids, [5, 7]);
    const headers = await client.fetchHeaders('INBOX', uids);
    assert.equal(headers.length, 2);
    assert.equal(headers[0].uid, 5);
    assert.equal(headers[0].subject, 'Fixture subject 5', 'MIME encoded-words are decoded');
    assert.equal(headers[0].from, 'Fixture Sender <sender@example.com>');
    assert.equal(headers[0].seen, true);
    const message = await client.fetchMessage('INBOX', 5);
    assert.equal(message.text.trim(), 'Plain fixture body.');
    assert.equal(message.html.trim(), '<p>HTML fixture body.</p>');
    await client.close();
  } finally { await imap.close(); }
  const blocks = parseFetchBlocks('* 1 FETCH (UID 1 BODY[] {5}\r\nab"cd)\r\nD9 OK\r\n');
  assert.equal(blocks[0].literals[0].value, 'ab"cd', 'literals containing parens and quotes do not confuse the block walker');
});

test('the SMTP client authenticates, dot-stuffs the body and reads the response', async () => {
  const smtp = smtpFixture();
  await smtp.listen();
  try {
    const client = new SmtpClient({ host: '127.0.0.1', port: smtp.port(), secure: false, user: 'hello@example.com', password: 'fixture-pass' });
    await client.open();
    await client.send({ from: 'hello@example.com', to: ['target@example.net'], subject: 'Fixture send', text: 'Line one.\r\n..dot line.\r\n.' });
    assert.ok(smtp.wasAuthed(), 'AUTH PLAIN was sent');
    assert.equal(smtp.seen.length, 1);
    assert.ok(smtp.seen[0].includes('Subject: Fixture send'), 'the message includes headers');
    assert.ok(smtp.seen[0].endsWith('..') && smtp.seen[0].includes('\r\n...dot line.') && !smtp.seen[0].includes('\r\n.\r\n'), 'the leading dot is wire-escaped once and the terminator stays outside the message');
    client.close();
  } finally { await smtp.close(); }
});

test('mailbox configuration stores secrets safely and the full read/send pipeline runs through the API', async () => {
  const f = await plane();
  const imap = imapFixture({ 5: MULTIPART });
  const smtp = smtpFixture();
  await Promise.all([imap.listen(), smtp.listen()]);
  try {
    await assert.rejects(f.instance.handle(f.actor, 'GET', '/mailbox/messages', {}, context('folder=INBOX')), error => error.status === 409, 'unconfigured mailbox is refused');
    await f.instance.handle(f.actor, 'PUT', '/mailbox', { imap: { host: '127.0.0.1', port: imap.port(), secure: false, user: 'hello@example.com', password: 'fixture-pass-123' }, smtp: { host: '127.0.0.1', port: smtp.port(), secure: false } }, context(''));
    const state = (await f.instance.handle(f.actor, 'GET', '/mailbox', {}, context(''))).body;
    assert.equal(state.configured, true);
    assert.equal(state.imap.host, '127.0.0.1');
    f.instance.store.db.exec('PRAGMA wal_checkpoint(FULL)');
    const { readFile } = await import('node:fs/promises');
    const bytes = await readFile(join(f.directory, 'control.sqlite'));
    assert.equal(bytes.includes(Buffer.from('fixture-pass-123')), false, 'the mailbox password is never stored in plaintext');
    const tested = (await f.instance.handle(f.actor, 'POST', '/mailbox/test', {}, context(''))).body;
    assert.equal(tested.state, 'ok');
    assert.deepEqual(tested.folders.map(item => item.name), ['INBOX', 'Sent']);
    assert.match(tested.smtpState, /^reachable/);
    const list = (await f.instance.handle(f.actor, 'GET', '/mailbox/messages', {}, context('folder=INBOX&limit=10'))).body;
    assert.equal(list.messages.length, 2);
    assert.equal(list.messages.at(-1).subject, 'Fixture subject 5', 'messages are listed newest first');
    const message = (await f.instance.handle(f.actor, 'GET', '/mailbox/5', {}, context('folder=INBOX'))).body;
    assert.equal(message.subject, 'Multipart fixture');
    assert.equal(message.text.trim(), 'Plain fixture body.');
    const sent = (await f.instance.handle(f.actor, 'POST', '/mailbox/send', { to: 'Target <target@example.net>', subject: 'Fixture send', text: 'Outbound fixture body.' }, context(''))).body;
    assert.equal(sent.sent, true);
    assert.deepEqual(sent.to, ['target@example.net'], 'display-name recipients are reduced to addresses');
    assert.ok(smtp.wasAuthed());
    const audits = f.instance.store.audits().map(item => item.action);
    assert.ok(audits.includes('mailbox.send'));
    const agent = await (async () => { const p = await f.instance.handle(f.actor, 'POST', '/projects', { name: 'Scoped' }, context()); const outcome = await f.instance.handle(f.actor, 'POST', '/tokens', { name: 'Scoped agent', scopes: ['apps:read'], projectIds: [p.body.id], days: 1 }, context()); return outcome.body.token; })();
    await assert.rejects(f.instance.handle(authenticate(f.instance.store, agent), 'GET', '/mailbox', {}, context('')), error => error.status === 403, 'agents cannot read the owner mailbox');
  } finally { await Promise.all([imap.close(), smtp.close()]); await f.close(); }
});
