from pathlib import Path
path = Path('src/create-app.js')
content = path.read_text()
old = "      memorySummary: {\n        projectGoal: memory.projectGoal ?? '',\n        architectureRules: memory.architectureRules ?? '',\n        blockedPatterns: memory.blockedPatterns?.length ?? 0\n      },"
new = "      memorySummary: {\n        projectGoal: memory.projectGoal ?? '',\n        architectureRules: memory.architectureRules ?? '',\n        blockedPatterns: memory.blockedPatterns?.length ?? 0,\n        sourceDirectory: memory.sourceDirectory ?? ''\n      },"
if old not in content:
    raise SystemExit('memory summary block not found')
content = content.replace(old, new, 1)
path.write_text(content)
