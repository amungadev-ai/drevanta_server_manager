"""Private stdin/stdout bridge using verified TLS IMAP and SMTP. No third-party runtime."""
import base64
import email
import email.policy
import email.utils
import imaplib
import json
import re
import smtplib
import socket
import ssl
import sys
from email.message import EmailMessage
from html.parser import HTMLParser

MAX_MESSAGE = 20 * 1024 * 1024
MAX_ATTACHMENTS = 10 * 1024 * 1024


def address(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-zA-Z0-9.-]{1,189}", value):
        raise ValueError('Use a complete email address without a display name.')
    return value.lower()


def recipients(value):
    values = value if isinstance(value, list) else [item.strip() for item in str(value or '').split(',') if item.strip()]
    if len(values) > 50:
        raise ValueError('A message supports at most 50 recipients per field.')
    return [address(item) for item in values]


def folder_name(value):
    if not isinstance(value, str) or not value or len(value) > 120 or re.search(r'[\x00-\x1f\x7f]', value):
        raise ValueError('Invalid mailbox folder.')
    # IMAP modified UTF-7 keeps Unicode folder names compatible with IMAP4rev1.
    result, buffered = [], []
    def flush():
        if buffered:
            result.append('&' + base64.b64encode(''.join(buffered).encode('utf-16-be')).decode().rstrip('=').replace('/', ',') + '-')
            buffered.clear()
    for character in value:
        if ' ' <= character <= '~':
            flush()
            result.append('&-' if character == '&' else character)
        else:
            buffered.append(character)
    flush()
    return ''.join(result)


def decode_folder(value):
    def convert(match):
        text = match.group(1)
        return '&' if not text else base64.b64decode(text.replace(',', '/') + '=' * (-len(text) % 4)).decode('utf-16-be')
    return re.sub(r'&([^-]*)-', convert, value)


def quote(value):
    return '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"'


class PlainHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts, self.hidden = [], 0
    def handle_starttag(self, tag, attrs):
        if tag in ['script', 'style']: self.hidden += 1
        if tag in ['br', 'p', 'div', 'li']: self.parts.append('\n')
    def handle_endtag(self, tag):
        if tag in ['script', 'style'] and self.hidden: self.hidden -= 1
    def handle_data(self, value):
        if not self.hidden: self.parts.append(value)


def make_message(username, data):
    message = EmailMessage()
    message['From'] = address(username)
    destinations = {key: recipients(data.get(key, [])) for key in ['to', 'cc', 'bcc']}
    if not any(destinations.values()) and not data.get('draft'):
        raise ValueError('Choose at least one recipient.')
    if sum(map(len, destinations.values())) > 50: raise ValueError('A message supports at most 50 recipients.')
    for key, values in destinations.items():
        if values: message[key.title()] = ', '.join(values)
    subject = data.get('subject', '')
    if not isinstance(subject, str) or len(subject) > 300 or '\r' in subject or '\n' in subject: raise ValueError('Invalid subject.')
    text = data.get('text', '')
    if not isinstance(text, str) or len(text.encode()) > 1024 * 1024: raise ValueError('Message text exceeds 1 MiB.')
    message['Subject'] = subject
    message['Date'] = email.utils.formatdate(localtime=False)
    message['Message-ID'] = data.get('messageId') or email.utils.make_msgid(domain=username.rsplit('@', 1)[1])
    message.set_content(text)
    attachments, size = data.get('attachments', []), 0
    if not isinstance(attachments, list) or len(attachments) > 10: raise ValueError('Use at most ten attachments.')
    for item in attachments:
        filename = item.get('filename', '')
        if not isinstance(filename, str) or not filename or len(filename) > 180 or re.search(r'[\x00-\x1f\x7f/\\]', filename): raise ValueError('Invalid attachment filename.')
        content = base64.b64decode(item.get('content', ''), validate=True)
        size += len(content)
        if size > MAX_ATTACHMENTS: raise ValueError('Attachments exceed 10 MiB.')
        media_type = item.get('type') or 'application/octet-stream'
        if not re.fullmatch(r'[a-zA-Z0-9.+-]+/[a-zA-Z0-9.+-]+', media_type): raise ValueError('Invalid attachment content type.')
        maintype, subtype = media_type.split('/')
        message.add_attachment(content, maintype=maintype, subtype=subtype, filename=filename)
    if len(message.as_bytes()) > MAX_MESSAGE: raise ValueError('The encoded message is too large.')
    return message


def execute(data):
    username = address(data['username'])
    hostname, endpoint = data['hostname'], data.get('connectHost', '127.0.0.1')
    if not re.fullmatch(r'[a-zA-Z0-9.-]{1,253}', hostname): raise ValueError('Invalid mail hostname.')
    context = ssl.create_default_context(cafile=data.get('caFile'))
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    class IMAP(imaplib.IMAP4_SSL):
        def _create_socket(self, timeout):
            return context.wrap_socket(socket.create_connection((endpoint, self.port), timeout or 20), server_hostname=hostname)
    class SMTP(smtplib.SMTP_SSL):
        def _get_socket(self, host, port, timeout):
            return context.wrap_socket(socket.create_connection((endpoint, port), timeout or 20), server_hostname=hostname)

    def connect_imap():
        connection = IMAP(hostname, int(data['imapPort']), ssl_context=context, timeout=20)
        connection.login(username, data['password'])
        status, capabilities = connection.capability()
        if status == 'OK': connection.capabilities = tuple(b' '.join(capabilities).upper().split())
        return connection

    def ensure_folder(connection, name):
        encoded = quote(folder_name(name))
        status, listing = connection.list('""', encoded)
        if status != 'OK' or not any(listing):
            status, _ = connection.create(encoded)
            if status != 'OK': raise ValueError('The mailbox folder could not be created.')
        return encoded

    action = data['action']
    if action == 'send':
        message = make_message(username, data['message'])
        transmitting, acknowledged, refused = False, False, {}
        try:
            with SMTP(hostname, int(data['smtpPort']), timeout=20, context=context) as smtp:
                smtp.login(username, data['password'])
                transmitting = True
                refused = smtp.send_message(message)
                acknowledged = True
        except (smtplib.SMTPResponseException, smtplib.SMTPRecipientsRefused):
            if not acknowledged: raise
        except (OSError, smtplib.SMTPServerDisconnected):
            if not acknowledged:
                if transmitting: return {'ok': False, 'code': 'delivery_uncertain', 'error': 'SMTP acknowledgement was lost. Inspect the queue or recipient before sending again.'}
                raise
        copied = False
        try:
            connection = connect_imap()
            try:
                copied = connection.append(ensure_folder(connection, 'Sent'), '\\Seen', None, message.as_bytes(policy=email.policy.SMTP))[0] == 'OK'
            finally: connection.logout()
        except Exception:
            pass
        return {'ok': True, 'status': 'submitted_with_refusals' if refused else 'submitted', 'refusedRecipients': list(refused), 'messageId': str(message['Message-ID']), 'sentCopySaved': copied, 'deliveryVerified': False}

    connection = connect_imap()
    try:
        if action == 'authenticate':
            with SMTP(hostname, int(data['smtpPort']), timeout=20, context=context) as smtp:
                smtp.login(username, data['password'])
            return {'ok': True, 'authenticated': True}
        if action == 'folders':
            status, listing = connection.list()
            if status != 'OK': raise ValueError('Folder listing failed.')
            folders = []
            for row in listing[:100]:
                if not row or not isinstance(row, bytes): continue
                match = re.match(rb'\([^)]*\)\s+(?:"[^"]*"|NIL)\s+(.*)$', row)
                if not match or b'\\Noselect' in row: continue
                raw = match[1].decode()
                if raw.startswith('"') and raw.endswith('"'): raw = raw[1:-1].replace('\\"', '"').replace('\\\\', '\\')
                name = decode_folder(raw)
                state, values = connection.status(quote(raw), '(MESSAGES UNSEEN)')
                count = re.search(rb'MESSAGES (\d+)', values[0] or b'') if state == 'OK' else None
                unseen = re.search(rb'UNSEEN (\d+)', values[0] or b'') if state == 'OK' else None
                folders.append({'name': name, 'messages': int(count[1]) if count else None, 'unread': int(unseen[1]) if unseen else None})
            return {'ok': True, 'folders': folders}
        folder = data.get('folder', 'INBOX')
        if action == 'folder-create':
            ensure_folder(connection, folder)
            return {'ok': True, 'folder': folder}
        if action == 'draft':
            message = make_message(username, {**data['message'], 'draft': True})
            if connection.append(ensure_folder(connection, 'Drafts'), '\\Draft', None, message.as_bytes(policy=email.policy.SMTP))[0] != 'OK': raise ValueError('Draft could not be saved.')
            return {'ok': True, 'saved': True, 'messageId': str(message['Message-ID'])}
        status, _ = connection.select(quote(folder_name(folder)), readonly=action in ['list', 'get', 'attachment'])
        if status != 'OK': raise ValueError('The mailbox folder is unavailable.')
        validity = str(int(connection.response('UIDVALIDITY')[1][0]))
        if action != 'list' and str(data.get('uidValidity')) != validity: raise ValueError('The folder changed. Refresh its messages before continuing.')
        if action == 'list':
            search = data.get('search', '')
            if not isinstance(search, str) or len(search) > 200 or re.search(r'[\x00-\x1f]', search): raise ValueError('Invalid mailbox search.')
            criterion = ['FLAGGED'] if data.get('starred') else ['ALL']
            if search:
                if not search.isascii(): raise ValueError('This IMAP search currently accepts ASCII text. Unicode messages remain readable.')
                criterion += ['TEXT', quote(search)]
            status, found = connection.uid('search', None, *criterion)
            if status != 'OK': raise ValueError('Message search failed.')
            ids = found[0].split()[-50:][::-1]
            messages = []
            for uid in ids:
                state, parts = connection.uid('fetch', uid, '(BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID)] FLAGS RFC822.SIZE)')
                item = next((part for part in parts or [] if isinstance(part, tuple)), None)
                if state != 'OK' or not item: continue
                header = email.message_from_bytes(item[1], policy=email.policy.default)
                meta = item[0]
                size = re.search(rb'RFC822.SIZE (\d+)', meta)
                messages.append({'uid': int(uid), 'uidValidity': validity, 'folder': folder, 'subject': str(header.get('Subject', '')), 'from': str(header.get('From', '')), 'to': str(header.get('To', '')), 'date': str(header.get('Date', '')), 'messageId': str(header.get('Message-ID', '')), 'seen': b'\\Seen' in meta, 'starred': b'\\Flagged' in meta, 'size': int(size[1]) if size else None})
            return {'ok': True, 'folder': folder, 'uidValidity': validity, 'messages': messages, 'total': len(found[0].split()), 'limit': 50}
        uid = str(data.get('uid', ''))
        if not re.fullmatch(r'[1-9][0-9]{0,9}', uid): raise ValueError('Invalid message UID.')
        if action == 'flags':
            for key, flag in [('seen', '\\Seen'), ('starred', '\\Flagged')]:
                if key in data:
                    if not isinstance(data[key], bool): raise ValueError('Invalid message flag.')
                    if connection.uid('store', uid, '+FLAGS.SILENT' if data[key] else '-FLAGS.SILENT', '(' + flag + ')')[0] != 'OK': raise ValueError('Message flags could not be updated.')
            return {'ok': True, 'updated': True}
        if action == 'move':
            destination = ensure_folder(connection, data['destination'])
            if b'MOVE' not in connection.capabilities and 'MOVE' not in connection.capabilities: raise ValueError('This IMAP server does not advertise MOVE.')
            if connection.uid('MOVE', uid, destination)[0] != 'OK': raise ValueError('The message could not be moved.')
            return {'ok': True, 'moved': True}
        if action not in ['get', 'attachment']: raise ValueError('Unsupported mail operation.')
        state, sizes = connection.uid('fetch', uid, '(RFC822.SIZE)')
        raw_size = b' '.join(item for item in sizes or [] if isinstance(item, bytes))
        match = re.search(rb'RFC822.SIZE (\d+)', raw_size)
        if state != 'OK' or not match or int(match[1]) > MAX_MESSAGE: raise ValueError('The message is unavailable or exceeds the 20 MiB reader limit.')
        state, parts = connection.uid('fetch', uid, '(BODY.PEEK[])')
        raw = next((part[1] for part in parts or [] if isinstance(part, tuple)), None)
        if state != 'OK' or raw is None or len(raw) > MAX_MESSAGE: raise ValueError('The message could not be read.')
        message = email.message_from_bytes(raw, policy=email.policy.default)
        attachments = list(message.iter_attachments())
        def attachment_bytes(part):
            return part.get_payload(decode=True) or part.as_bytes()
        if action == 'attachment':
            index = data.get('part')
            if not isinstance(index, int) or not 0 <= index < len(attachments): raise ValueError('Attachment not found.')
            part = attachments[index]
            content = attachment_bytes(part)
            if len(content) > MAX_ATTACHMENTS: raise ValueError('Attachment exceeds the 10 MiB download limit.')
            filename = re.sub(r'[\x00-\x1f\x7f/\\]', '_', part.get_filename() or 'attachment')[:180]
            return {'ok': True, 'filename': filename, 'type': part.get_content_type(), 'content': base64.b64encode(content).decode()}
        body = message.get_body(preferencelist=('plain', 'html'))
        text = str(body.get_content()) if body else ''
        if body and body.get_content_type() == 'text/html':
            parser = PlainHTML(); parser.feed(text); text = ''.join(parser.parts)
        return {'ok': True, 'uid': int(uid), 'uidValidity': validity, 'folder': folder, 'subject': str(message.get('Subject', '')), 'from': str(message.get('From', '')), 'to': str(message.get('To', '')), 'date': str(message.get('Date', '')), 'messageId': str(message.get('Message-ID', '')), 'text': text[:1024 * 1024], 'attachments': [{'part': index, 'filename': part.get_filename() or 'attachment', 'type': part.get_content_type(), 'size': len(attachment_bytes(part))} for index, part in enumerate(attachments)]}
    finally:
        connection.logout()


def main():
    try:
        raw = sys.stdin.buffer.read(30 * 1024 * 1024 + 1)
        if len(raw) > 30 * 1024 * 1024: raise ValueError('Mail request is too large.')
        result = execute(json.loads(raw))
    except (smtplib.SMTPAuthenticationError, imaplib.IMAP4.error):
        result = {'ok': False, 'code': 'mail_authentication_failed', 'error': 'The mail server rejected this mailbox operation. Check its credentials and folder state.'}
    except ssl.SSLError:
        result = {'ok': False, 'code': 'mail_tls_failed', 'error': 'Mail TLS verification failed. Check the hostname, certificate and renewal.'}
    except (smtplib.SMTPResponseException, smtplib.SMTPRecipientsRefused):
        result = {'ok': False, 'code': 'smtp_rejected', 'error': 'SMTP rejected the message. No delivery success is claimed.'}
    except (OSError, smtplib.SMTPException):
        result = {'ok': False, 'code': 'mail_unavailable', 'error': 'The mail service did not complete the operation.'}
    except ValueError as error:
        # Deliberately report only our bounded, static validation messages.
        safe = str(error)
        result = {'ok': False, 'code': 'invalid_mail_request', 'error': safe if safe.startswith(('Invalid ', 'The folder changed.', 'The message ', 'The mailbox ', 'Message flags ', 'Message search ', 'This IMAP server ', 'Attachment ', 'Use at most ', 'A message ', 'Choose at least ')) and len(safe) < 240 else 'The mail request or message state is invalid. Refresh the mailbox and review the input.'}
    except (KeyError, TypeError):
        result = {'ok': False, 'code': 'invalid_mail_request', 'error': 'The mail request or message state is invalid. Refresh the mailbox and review the input.'}
    print(json.dumps(result))


if __name__ == '__main__':
    main()
