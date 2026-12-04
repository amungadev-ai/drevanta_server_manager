import base64
import pathlib
import sys
import unittest
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from mail_client import make_message, folder_name, decode_folder, PlainHTML


class MailClientTests(unittest.TestCase):
    def test_mime_preserves_unicode_and_attachments(self):
        message = make_message('alice@school.test', {'to': ['bob@school.test'], 'subject': 'Habari 学校', 'text': 'Karibu 学校', 'attachments': [{'filename': 'photo.txt', 'type': 'text/plain', 'content': base64.b64encode(b'private').decode()}]})
        self.assertEqual(str(message['From']), 'alice@school.test')
        self.assertEqual(str(message['Subject']), 'Habari 学校')
        self.assertEqual(next(message.iter_attachments()).get_payload(decode=True), b'private')
    def test_injected_headers_and_attachment_paths_rejected(self):
        for data in [{'to': ['bob@school.test\r\nBcc:someone@school.test']}, {'to': ['bob@school.test'], 'subject': 'Hello\nBcc:someone@school.test'}, {'to': ['bob@school.test'], 'attachments': [{'filename': '../secret', 'content': ''}]}]:
            with self.assertRaises(ValueError): make_message('alice@school.test', data)
    def test_folder_names_round_trip_and_controls_rejected(self):
        for folder in ['INBOX', 'School & parents', '学校/学生']:
            self.assertEqual(decode_folder(folder_name(folder)), folder)
        with self.assertRaises(ValueError): folder_name('INBOX\r\nUID STORE 1 +FLAGS (\\Deleted)')
    def test_plain_reader_drops_scripts_without_loading_remote_content(self):
        parser = PlainHTML(); parser.feed('<p>Hello</p><script>steal()</script><style>hidden</style><img src="https://tracker.test/pixel"><div>School</div>')
        self.assertIn('Hello', ''.join(parser.parts)); self.assertIn('School', ''.join(parser.parts)); self.assertNotIn('steal', ''.join(parser.parts)); self.assertNotIn('tracker', ''.join(parser.parts))

if __name__ == '__main__': unittest.main()
