"""deploy/n8n/digest: сценарий n8n «сводка новостей в Спутник» собран из актуального кода узлов."""
import importlib.util
import json
import unittest
from pathlib import Path

DIR = Path(__file__).resolve().parents[2] / "deploy" / "n8n" / "digest"
spec = importlib.util.spec_from_file_location("n8n_digest_build", DIR / "build.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class Digest(unittest.TestCase):
    def test_json_is_rebuilt_from_node_code(self):
        saved = json.loads((DIR / "digest-workflow.json").read_text())
        self.assertEqual(saved, build.build(), "после правки *.js запустите deploy/n8n/digest/build.py")

    def test_chain_and_secrets(self):
        wf = build.build()
        names = {n["name"] for n in wf["nodes"]}
        for source, out in wf["connections"].items():
            self.assertIn(source, names)
            self.assertTrue(all(c["node"] in names for c in out["main"][0]))
        text = json.dumps(wf, ensure_ascii=False)
        self.assertIn("ВСТАВЬТЕ_АДРЕС_ВЕБХУКА", text, "в репозитории — только заглушки")
        self.assertNotIn('"credentials"', text)
        self.assertEqual(wf["settings"]["timezone"], "Europe/Moscow")

    def test_code_avoids_globals_missing_in_n8n_sandbox(self):
        for file in ("settings.js", "parse.js", "compose.js"):
            code = (DIR / file).read_text()
            for name in ("new URL(", "URLSearchParams", "require(", "fetch("):
                self.assertNotIn(name, code, f"{file}: {name} нет в Code-узле n8n")


if __name__ == "__main__":
    unittest.main()
