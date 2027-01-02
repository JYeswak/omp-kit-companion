import sys
import pysafe

FORBIDDEN_HARDWARE = b"6DB5AC0E-9BD1-5020-94C7-06AF13898E68"


def forbidden_local_mac() -> bool:
    if sys.platform != "darwin" or "selftest" in sys.argv:
        return False
    try:
        result = pysafe.run_bounded(["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], 5, cap_bytes=65536)
        return FORBIDDEN_HARDWARE in result.stdout
    except Exception:
        return True
