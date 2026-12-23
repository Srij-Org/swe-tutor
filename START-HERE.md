# Start here: setting up Personal Tutor on your computer

You don't need any technical knowledge for this. It takes about 15 to 30 minutes, and most of that
is waiting while things download. The steps differ a little on a Mac and on Windows: follow the
part for your computer.

Personal Tutor used to be called SWE Tutor. If you installed it then, nothing changes for you: your
app and shortcuts keep the name SWE Tutor, and your notes stay in **SWE Brain**.

**You need:**

- **A Mac** with macOS 13 (Ventura) or newer, **or a Windows PC** with Windows 10 or 11. About 3 GB
  of free space, and an internet connection.
- An Anthropic account with some credit on it. Personal Tutor uses Claude to write your lessons and
  questions, and Anthropic charges a little for each one. Step 3 shows you how to set that up, with a
  monthly limit so it can't cost more than you choose.

You won't need your computer's password at any point (on Windows, installing Git may ask for it; see
step 2).

## 1. Put the Personal Tutor folder in your home folder

If you were sent a GitHub link: open it, sign in, click the green **Code** button, then
**Download ZIP**.

**On a Mac**, it unzips itself into your Downloads folder. Then, in Finder:

1. Rename the folder to `swe-tutor`.
2. Move it into your home folder (in Finder's menu bar, choose **Go → Home** to find it).

**On Windows**, it lands in your Downloads folder as a ZIP file. In File Explorer:

1. Right-click the ZIP file and choose **Extract All…**, then **Extract**.
2. Rename the extracted folder to `swe-tutor`.
3. Move it into your user folder (`C:\Users\your name`): type `%USERPROFILE%` into File Explorer's
   address bar and press **Enter** to open it.

Why: Downloads can get cleared out, and your Desktop and Documents folders are often synced to
iCloud or OneDrive, which can remove files to save space. If you skip this, the installer warns you
(on a Mac it offers to move the folder for you).

## 2. Run the installer

### On a Mac

1. Open **Terminal**: press **⌘ Space**, type `Terminal`, then press **Return**. A window with text
   opens. That's normal.
2. Type `bash` followed by a space. Don't press Return yet.
3. Open your `swe-tutor` folder in Finder and drag the file called **Install Personal Tutor** into the
   Terminal window. Its location appears after `bash `.
4. Press **Return**.

Along the way:

- If your Mac asks whether **Terminal** may access a folder, click **Allow**.
- If a window asks to install the **command line developer tools**, click **Install**, then
  **Agree**. This can take 5 to 30 minutes. The installer waits, then carries on by itself.
- At the end it adds a **Personal Tutor** app (with a shortcut on your Desktop) and opens Personal Tutor in
  your web browser. If your Mac asks whether **Personal Tutor** may use your Documents folder, click
  **Allow**: it keeps your notes there.

### On Windows

1. Open your `swe-tutor` folder in File Explorer and double-click **Install Personal Tutor** (the file
   called `Install Personal Tutor.cmd`). A window with text opens. That's normal.
2. If a blue box says **Windows protected your PC**, click **More info**, then **Run anyway**.
   Windows says this about any program it hasn't seen many people run. If instead a box asks
   **Do you want to run this file?**, click **Run**.

Along the way:

- Personal Tutor needs **Git for Windows** (free). If you don't have it, the installer asks whether to
  install it: type `y` and press **Enter**. Windows may ask whether to allow it to make changes:
  click **Yes**. (If the installer can't do it, it shows a link: install Git from there with the
  default options, then double-click **Install Personal Tutor** again.)
- At the end it adds **Personal Tutor** to the Start menu and your Desktop, and opens Personal Tutor in your
  web browser.

If something goes wrong, the installer says so in red. Nothing will be broken, and it's always safe
to run the installer again.

The installer also asks whether to add the machine-learning extra. That is PyTorch, a large
download. It lets the review scheduler learn from your own reviews, and the machine-learning labs
run on it. The answer is saved, so running the installer again keeps it. To add it later:

- **On a Mac:** do step 2 again, but before pressing **Return** type a space and `--with-ml` after
  the installer's location.
- **On Windows:** open your `swe-tutor` folder in File Explorer, click the address bar at the top,
  type `cmd /c "Install Personal Tutor.cmd" -WithMl` and press **Enter**.

## 3. Connect Claude (your API key)

Your browser now shows Personal Tutor's welcome page. Its first step asks for an **API key**, a long
password that lets Personal Tutor use Claude on your account:

1. Go to [platform.claude.com](https://platform.claude.com/settings/keys) and sign in, or create an
   account. This is separate from a Claude.ai subscription, if you have one.
2. Open [Billing](https://platform.claude.com/settings/billing). Add some credit (start small) and
   set a **monthly spend limit**.
3. Open [API keys](https://platform.claude.com/settings/keys), click **Create Key**, name it
   "Personal Tutor", and copy it. It starts with `sk-ant-`. You can only see it once, so paste it in
   straight away.
4. Back on the welcome page, paste it into **Your API key** and click **Save key**.

Treat the key like a password: don't share it. Personal Tutor keeps it only on your computer. If you lose
it, just create a new one and paste that in (**Settings → Claude → Use a different key**).

## 4. Choose what to learn, tell it about you, then begin

Still on the welcome page:

1. **What do you want to learn?** Nothing is chosen for you. Click the subjects you want:
   mathematics, psychology, software engineering, or several. You start in the first one you
   click, and each shows only its own things. Want something else (astronomy, music theory, the history of Rome)? Click **Something
   else**, say what and how deep, and Claude drafts it in about two minutes (about $0.35 to $0.75
   of credit, or nothing extra with your Claude subscription). You check the list of topics, take
   out what you don't want, and add it. [docs/SUBJECTS.md](docs/SUBJECTS.md) says more.
2. **About you:** a few sentences on what you've studied, what you already know (or that you're
   completely new), and what you want to get out of this. Every lesson and question is written
   with this in mind. You can also tick any areas you already know well. Click **Save about you**.
3. **Where to start:** for each starting area of your subjects, choose **Take diagnostic** (a short
   quiz that finds your level, if you've studied it before) or **Start from scratch**, and pick
   roughly how many **hours a week** you'd like to study. Click **Start learning**. The other areas
   open up as you go.

With more than one subject, each is its own space: the one you're in is named at the top of the
app, and clicking its name switches to another. The first time you open each one, it asks these
questions again, for that subject alone.

Under that is a link to **how to use it well**: a three-minute read on getting the most from each
session, and why it works. It's always there behind **Guide** at the top of the app.

From here, [docs/GUIDE.md](docs/GUIDE.md) explains what you'll see: sessions, the pages, the
keyboard shortcuts and what the words mean.

## Using it every day

- **To start:** on a Mac, double-click **Personal Tutor** on your Desktop (or press **⌘ Space** and type
  `Personal Tutor`); tip: drag it to your Dock. On Windows, open **Personal Tutor** from the Start menu or
  your Desktop. It opens in your web browser. After an update the first start can take a minute
  or two while it gets your data ready; clicking it again meanwhile just keeps waiting.
- **To stop:** use **Settings → About → Quit** in the app. On a Mac you can also right-click **Personal Tutor** in
  the Dock and choose **Quit**. Your progress is saved as you go.
- **Costs:** **Settings → Spending** shows what you've spent this month and has a monthly budget
  you can lower. The limit you set on platform.claude.com is the hard stop. Costs go with how
  much you study, not how many subjects you have: you study one at a time.
- **Your subjects:** switch between them from the subject's name at the top of the app. Reviews in
  the others wait for you. **Settings → Subjects** switches subjects on and off (nothing you
  learned is lost).
- **Your computer must stay on** while you use it, and needs the internet (Claude runs online).

## Optional: your notes in Obsidian

Personal Tutor writes notes about everything you learn into **Documents → Obsidian → Personal Tutor Brain** (*SWE Brain* if you installed before the rename; on
Windows, if OneDrive backs up your Documents folder, it's the Documents folder inside OneDrive). To
browse them as a linked map, install [Obsidian](https://obsidian.md) (free), choose
**Open folder as vault**, and pick that folder.

## If something goes wrong

- **"Apple could not verify…" when you double-click the installer (Mac):** use the Terminal steps
  in step 2 instead. They avoid that warning.
- **"Windows protected your PC" (Windows):** click **More info**, then **Run anyway**. For **Do you
  want to run this file?**, click **Run**.
- **"Personal Tutor didn't start":** on a Mac, click **Show log** to see why (it says this when the tutor
  stopped while it was starting, or still hadn't answered after 20 minutes). On Windows, the reason is
  in `.tools\tutor-errors.log` inside your `swe-tutor` folder. Running the installer again repairs
  most problems.
- **"Personal Tutor can't open your Obsidian vault folder" (Mac):** open **System Settings → Privacy &
  Security → Files and Folders**, find **Personal Tutor**, and turn on **Documents Folder**. Then quit
  Personal Tutor and open it again.
- **"Windows is blocking Personal Tutor from your Obsidian vault folder" (Windows):** Controlled folder
  access is on. In **Windows Security → Virus & threat protection → Ransomware protection**, choose
  **Allow an app through Controlled folder access** and add the program the message names. Then quit
  Personal Tutor and open it again.
- **"Shell questions are off" in Settings → How the tutor works (Windows):** install
  [Git for Windows](https://git-scm.com/download/win), then quit Personal Tutor and open it again.
- **"Your Anthropic account has no API credits":** add credit at
  [platform.claude.com → Billing](https://platform.claude.com/settings/billing).
- **The Desktop shortcut stopped working after you moved the folder:** run the installer again
  from the folder's new place.
- **Anything else:** take a screenshot of the error (or of the installer's window) and send it to
  whoever gave you Personal Tutor.

## Updating to a new version

**Have you added topics with Curriculum research (Plan → Research and lessons)?** Step 3 below replaces the file
they're kept in, so keep a copy. If you've never used Curriculum research, skip this.

- **Before you start:** open your `swe-tutor` folder (in Finder on a Mac, File Explorer on Windows),
  then `curriculum`, then `custom`. Copy `added-topics.yaml` (Windows may show it as just
  `added-topics`) and paste it on your Desktop: **⌘ C** then **⌘ V** on a Mac, **Ctrl C** then
  **Ctrl V** on Windows.
- **After step 3, before you run the installer:** copy it from your Desktop back into that `custom`
  folder. When asked, click **Replace** on a Mac, or **Replace the file in the destination** on
  Windows. (If the new version came with extra topics in that file, you won't see those.)

1. Quit Personal Tutor (**Settings → About → Quit**).
2. Download the new version (step 1) and open its folder.
3. Select everything in it (**⌘ A** on a Mac, **Ctrl A** on Windows) and drag it all into your
   `swe-tutor` folder. When asked, choose to replace the files (on a Mac, tick **Apply to all** and
   click **Replace**; on Windows, click **Replace the files in the destination**). Your progress (the
   `data` folder) and your API key aren't in the download, so they're kept.
4. Run the installer again (step 2).

## Removing Personal Tutor

Quit it, then delete your `swe-tutor` folder (this deletes your progress) and the shortcuts:

- **On a Mac:** **Personal Tutor** in your home folder's **Applications** folder, and the shortcut on
  your Desktop.
- **On Windows:** **Personal Tutor** on your Desktop, and in the Start menu (right-click it there, choose
  **More → Open file location**, and delete it in the folder that opens).

Your notes stay in **Documents → Obsidian → Personal Tutor Brain** (or *SWE Brain*) until you delete that too. You can also
delete the API key on [platform.claude.com](https://platform.claude.com/settings/keys).
