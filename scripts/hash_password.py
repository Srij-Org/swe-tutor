"""The phone's sign-in password, as the hash its deployment stores (TUTOR_AUTH_PASSWORD_HASH).

    uv run python scripts/hash_password.py

Asks for the password twice (nothing is shown or saved) and prints the hash to paste into
Vercel's environment variables. Use a password you'll let iCloud Keychain remember.
"""

import getpass
import sys

from swe_tutor.api.auth import hash_password


def main() -> int:
    first = getpass.getpass("Password for the phone: ")
    if len(first) < 12:
        print("Use at least 12 characters: this is on the public internet.")
        return 2
    if getpass.getpass("Again: ") != first:
        print("They didn't match.")
        return 2
    print("\nTUTOR_AUTH_PASSWORD_HASH (paste it into Vercel as is):\n")
    print(hash_password(first))
    return 0


if __name__ == "__main__":
    sys.exit(main())
