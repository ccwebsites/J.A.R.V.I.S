#!/usr/bin/env python3
"""Send text to the user's own Telegram chat, when they ask for it ("send that to my Telegram").

  telegram.py "<text>"      or the text on standard input:
  telegram.py <<'TELEGRAM_END'
  ...
  TELEGRAM_END

It goes only to the chat in JARVIS's settings; no other chat can be given. The running JARVIS sends it,
so the bot token never leaves the app. Prints "Sent ..." when Telegram took it, and why not otherwise.
"""
import json
import os
import socket
import sys

STATE = os.environ.get('JARVIS_STATE_DIR') or os.path.expanduser('~/.jarvis')
SOCK = os.path.join(STATE, 'jarvis.sock')


def call(req, timeout):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        s.connect(SOCK)
    except OSError:
        return {'ok': False, 'text': 'Not sent: JARVIS is not running on this device.'}
    try:
        s.sendall((json.dumps(req) + '\n').encode())
        buf = b''
        while not buf.endswith(b'\n'):
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
        return json.loads(buf)
    except (OSError, ValueError):
        return {'ok': False, 'text': 'Not confirmed: JARVIS gave no answer.'}


def main(argv):
    text = (' '.join(argv) if argv else '' if sys.stdin.isatty() else sys.stdin.read()).strip()
    if not text:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    r = call({'op': 'telegram', 'text': text}, 50)
    print(r.get('text', 'Not confirmed: JARVIS gave no answer.'))
    return 0 if r.get('ok') else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
