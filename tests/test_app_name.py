"""The app is Personal Tutor; installs from before the rename keep their vault and Mac app names, so
notes, Dock icons and macOS's permission to use Documents carry on as they were."""

from swe_tutor import config


def test_a_new_install_uses_the_new_names(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "documents_dir", lambda: tmp_path / "Documents")
    monkeypatch.setattr(config.Path, "home", lambda: tmp_path)
    assert config.APP_NAME == "Personal Tutor"
    assert config.default_vault() == tmp_path / "Documents" / "Obsidian" / "Personal Tutor Brain"
    assert config.launcher_name() == "Personal Tutor"


def test_an_install_from_before_the_rename_keeps_its_vault_and_app(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "documents_dir", lambda: tmp_path / "Documents")
    monkeypatch.setattr(config.Path, "home", lambda: tmp_path)
    (tmp_path / "Documents" / "Obsidian" / "SWE Brain").mkdir(parents=True)
    (tmp_path / "Applications" / "SWE Tutor.app").mkdir(parents=True)
    assert config.default_vault() == tmp_path / "Documents" / "Obsidian" / "SWE Brain"
    assert config.launcher_name() == "SWE Tutor"
    # Once there's a Personal Tutor.app (made by hand, say), that's the one macOS asks about.
    (tmp_path / "Applications" / "Personal Tutor.app").mkdir()
    assert config.launcher_name() == "Personal Tutor"
