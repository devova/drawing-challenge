import argparse
import re
import subprocess
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Host the Christmas Drawing Challenge.")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--tunnel", action="store_true", help="Get a public player link from OpenTunnel.")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")

    import uvicorn

    from .game import create_app

    origin = f"http://127.0.0.1:{args.port}"
    public_url = None
    if args.tunnel:
        try:
            route = subprocess.run(
                ["opentunnel", "route", "add", f"127.0.0.1:{args.port}"],
                capture_output=True, text=True, timeout=30, check=True,
            )
        except FileNotFoundError:
            parser.exit(1, "Install the anomalyco OpenTunnel CLI to use --tunnel.\n")
        except subprocess.CalledProcessError as error:
            parser.exit(1, f"Could not open the OpenTunnel route.\n{error.stderr}")
        except subprocess.TimeoutExpired:
            parser.exit(1, "OpenTunnel did not respond within 30 seconds.\n")
        match = re.search(r"https://[a-zA-Z0-9.-]+\.opentunnel\.xyz\b", route.stdout)
        if not match:
            parser.exit(1, "OpenTunnel did not return a public URL.\n")
        public_url = match.group(0)

    app = create_app(args.data_dir, public_url or origin, public_url is not None)
    print(f"Host     {origin}/host?key={app.state.host_key}", flush=True)
    print(f"Players  {public_url or origin}/play", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port, proxy_headers=False, access_log=False)
