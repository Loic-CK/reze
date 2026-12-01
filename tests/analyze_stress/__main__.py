import os
import sys

from . import main


sys.argv[0] = os.path.basename(sys.argv[0]).replace("__main__.py", "analyze_stress.py")
sys.exit(main())
