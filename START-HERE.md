# Start here: setting up SWE Tutor on your Mac

You don't need any technical knowledge for this. It takes about 15 to 30 minutes, and most of that
is waiting while things download.

**You need:**

- A Mac with macOS 13 (Ventura) or newer, about 3 GB of free space, and an internet connection.
  (Windows isn't supported.)
- An Anthropic account with some credit on it. SWE Tutor uses Claude to write your lessons and
  questions, and Anthropic charges a little for each one. Step 3 shows you how to set that up, with a
  monthly limit so it can't cost more than you choose.

You won't need your Mac's password at any point.

## 1. Put the SWE Tutor folder in your home folder

If you were sent a GitHub link: open it, sign in, click the green **Code** button, then
**Download ZIP**. Your Mac unzips it into your Downloads folder.

Then, in Finder:

1. Rename the folder to `swe-tutor`.
2. Move it into your home folder (in Finder's menu bar, choose **Go → Home** to find it).

Why: Downloads can get cleared out, and your Desktop and Documents folders are often synced to
iCloud, which can remove files to save space. If you skip this, the installer offers to move the
folder for you.

## 2. Run the installer

1. Open **Terminal**: press **⌘ Space**, type `Terminal`, then press **Return**. A window with text
   opens. That's normal.
2. Type `bash` followed by a space. Don't press Return yet.
3. Open your `swe-tutor` folder in Finder and drag the file called **Install SWE Tutor** into the
   Terminal window. Its location appears after `bash `.
4. Press **Return**.

The installer explains each step as it goes. Along the way:

- If your Mac asks whether **Terminal** may access a folder, click **Allow**.
- If a window asks to install the **command line developer tools**, click **Install**, then
  **Agree**. This can take 5 to 30 minutes. The installer waits, then carries on by itself.
- At the end it adds a **SWE Tutor** app (with a shortcut on your Desktop) and opens SWE Tutor in
  your web browser. If your Mac asks whether **SWE Tutor** may use your Documents folder, click
  **Allow**: it keeps your notes there.

If something goes wrong, the installer says so in red. Nothing will be broken, and it's always safe
to run the installer again (steps 1 to 4 above).

## 3. Connect Claude (your API key)

Your browser now shows SWE Tutor's welcome page. Its first step asks for an **API key**, a long
password that lets SWE Tutor use Claude on your account:

1. Go to [platform.claude.com](https://platform.claude.com/settings/keys) and sign in, or create an
   account. This is separate from a Claude.ai subscription, if you have one.
2. Open [Billing](https://platform.claude.com/settings/billing). Add some credit (start small) and
   set a **monthly spend limit**.
3. Open [API keys](https://platform.claude.com/settings/keys), click **Create Key**, name it
   "SWE Tutor", and copy it. It starts with `sk-ant-`. You can only see it once, so paste it in
   straight away.
4. Back on the welcome page, paste it into **Your API key** and click **Save key**.

Treat the key like a password: don't share it. SWE Tutor keeps it only on your Mac. If you lose it,
just create a new one and paste that in (**Settings → Claude API → Use a different key**).

## 4. Tell it about you, then begin

Still on the welcome page, write a few sentences in **About you**: what you've studied, what you
already know (or that you're completely new), and what you want to get out of this. Every lesson and
question is written with this in mind. You can also tick any subjects you already know well. Click
**Save about you**.

Then, under **Where to start**, choose for maths, programming and developer tooling: **Take
diagnostic** (a short quiz that finds your level, if you've studied it before) or **Start from
scratch**. Click **Begin**. The other subjects open up as you go.

From here, [docs/GUIDE.md](docs/GUIDE.md) explains what you'll see: sessions, the pages, the
keyboard shortcuts and what the words mean.

## Using it every day

- **To start:** double-click **SWE Tutor** on your Desktop (or press **⌘ Space** and type
  `SWE Tutor`). It opens in your web browser. Tip: drag it to your Dock.
- **To stop:** right-click **SWE Tutor** in the Dock and choose **Quit** (or use **Settings → Quit**
  in the app). Your progress is saved as you go.
- **Costs:** **Settings → Claude API** shows what you've spent this month and has a monthly budget
  you can lower. The limit you set on platform.claude.com is the hard stop.
- **Your Mac must stay on** while you use it, and needs the internet (Claude runs online).

## Optional: your notes in Obsidian

SWE Tutor writes notes about everything you learn into **Documents → Obsidian → SWE Brain**. To
browse them as a linked map, install [Obsidian](https://obsidian.md) (free), choose
**Open folder as vault**, and pick that folder.

## If something goes wrong

- **"Apple could not verify…" when you double-click the installer:** use the Terminal steps in
  step 2 instead. They avoid that warning.
- **"SWE Tutor didn't start":** click **Show log** to see why, or run the installer again, which
  repairs most problems.
- **"SWE Tutor can't open your Obsidian vault folder":** open **System Settings → Privacy &
  Security → Files and Folders**, find **SWE Tutor**, and turn on **Documents Folder**. Then quit
  SWE Tutor and open it again.
- **"Your Anthropic account has no API credits":** add credit at
  [platform.claude.com → Billing](https://platform.claude.com/settings/billing).
- **The Desktop shortcut stopped working after you moved the folder:** run the installer again
  from the folder's new place.
- **Anything else:** take a screenshot of the error (or of the Terminal window) and send it to
  whoever gave you SWE Tutor.

## Updating to a new version

1. Quit SWE Tutor (right-click it in the Dock, then **Quit**).
2. Download the new version (step 1) and open its folder.
3. Select everything in it (**⌘ A**) and drag it all into your `swe-tutor` folder. When asked, tick
   **Apply to all** and click **Replace**. Your progress (the `data` folder) and your API key aren't in the download, so they're
   kept.
4. Run the installer again (step 2).

## Removing SWE Tutor

Quit it, then move these to the Trash: your `swe-tutor` folder (this deletes your progress),
**SWE Tutor** in your home folder's **Applications** folder, and the shortcut on your Desktop. Your
notes stay in **Documents → Obsidian → SWE Brain** until you delete that too. You can also delete
the API key on [platform.claude.com](https://platform.claude.com/settings/keys).
