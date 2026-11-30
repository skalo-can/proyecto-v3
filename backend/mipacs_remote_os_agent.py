import ctypes
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

user32 = ctypes.windll.user32

MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800
KEYEVENTF_KEYUP = 0x0002

VK_MAP = {
    "Backspace": 0x08, "Tab": 0x09, "Enter": 0x0D, "Shift": 0x10,
    "Control": 0x11, "Alt": 0x12, "Escape": 0x1B, " ": 0x20,
    "PageUp": 0x21, "PageDown": 0x22, "End": 0x23, "Home": 0x24,
    "ArrowLeft": 0x25, "ArrowUp": 0x26, "ArrowRight": 0x27, "ArrowDown": 0x28,
    "Delete": 0x2E, "F1": 0x70, "F2": 0x71, "F3": 0x72, "F4": 0x73,
    "F5": 0x74, "F11": 0x7A, "F12": 0x7B,
}


def ejecutar_evento_os(ev: dict):
    kind = ev.get("kind", "")
    nx = float(ev.get("nx", -1))
    ny = float(ev.get("ny", -1))

    sw = user32.GetSystemMetrics(0)
    sh = user32.GetSystemMetrics(1)

    if 0.0 <= nx <= 1.0 and 0.0 <= ny <= 1.0:
        x = int(nx * sw)
        y = int(ny * sh)
        user32.SetCursorPos(x, y)

    btn = int(ev.get("button", 0))
    if kind == "mousedown":
        flag = MOUSEEVENTF_LEFTDOWN if btn == 0 else (MOUSEEVENTF_RIGHTDOWN if btn == 2 else MOUSEEVENTF_MIDDLEDOWN)
        user32.mouse_event(flag, 0, 0, 0, 0)
    elif kind == "mouseup":
        flag = MOUSEEVENTF_LEFTUP if btn == 0 else (MOUSEEVENTF_RIGHTUP if btn == 2 else MOUSEEVENTF_MIDDLEUP)
        user32.mouse_event(flag, 0, 0, 0, 0)
    elif kind == "dblclick":
        user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
        user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
        time.sleep(0.03)
        user32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
        user32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
    elif kind == "wheel":
        dy = int(ev.get("deltaY", 0))
        wheel_delta = -120 if dy > 0 else (120 if dy < 0 else 0)
        if wheel_delta != 0:
            user32.mouse_event(MOUSEEVENTF_WHEEL, 0, 0, wheel_delta, 0)
    elif kind in ("keydown", "keyup"):
        key = str(ev.get("key", ""))
        flags = KEYEVENTF_KEYUP if kind == "keyup" else 0
        vk = VK_MAP.get(key)
        if vk:
            user32.keybd_event(vk, 0, flags, 0)
        elif len(key) == 1:
            scan = user32.VkKeyScanW(ord(key))
            if scan != -1:
                vk_char = scan & 0xFF
                shift_needed = (scan >> 8) & 1
                if shift_needed and kind == "keydown":
                    user32.keybd_event(0x10, 0, 0, 0)
                user32.keybd_event(vk_char, 0, flags, 0)
                if shift_needed and kind == "keyup":
                    user32.keybd_event(0x10, 0, KEYEVENTF_KEYUP, 0)


class LocalInputHandler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        if self.path != "/inject":
            self.send_response(404)
            self.end_headers()
            return
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            ejecutar_evento_os(data)
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"status":"ok"}')
        except Exception as e:
            self.send_response(400)
            self._cors()
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))

    def log_message(self, format, *args):
        return


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 9876), LocalInputHandler)
    print("[MI_PACS OS Remote Control Agent] Escuchando en 127.0.0.1:9876...")
    server.serve_forever()
