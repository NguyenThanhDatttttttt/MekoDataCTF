import os
import sys
from pathlib import Path

if os.name != 'nt':
    raise SystemExit('Windows only')
windows_dir = Path(__file__).resolve().parent
root = windows_dir.parent
sys.path.insert(0, str(root / 'khoi-dong'))
import host_bridge

if __name__ == '__main__':
    host_bridge.main()
