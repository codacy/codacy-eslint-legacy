import { deepEqual, throws } from "assert"
import { Issue } from "codacy-seed"
import { CLIEngine } from "eslint"
import fs from "fs"
import os from "os"
import path from "path"

import { convertResults } from "../convertResults"
import { executeHandlingPluginFailures } from "../engineImpl"

function createProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codacy-eslint-legacy-"))
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), content)
  }
  return dir
}

function patternIds(options: CLIEngine.Options): string[] {
  const [, report] = executeHandlingPluginFailures(options, ["a.js"])
  return convertResults(report).map((r) => (r as Issue).patternId)
}

describe("executeHandlingPluginFailures", () => {
  const initialCwd = process.cwd()
  afterEach(() => process.chdir(initialCwd))

  const packageReadingPlugin = {
    "node_modules/eslint-plugin-reads-package-codacy-test/package.json": JSON.stringify({
      name: "eslint-plugin-reads-package-codacy-test",
      main: "index.js"
    }),
    "node_modules/eslint-plugin-reads-package-codacy-test/index.js": `
      const fs = require("fs")
      if (fs.existsSync("package.json") && String(JSON.parse(fs.readFileSync("package.json", "utf8")).version).startsWith("^")) {
        throw new Error("Invalid version")
      }
      module.exports = {
        rules: {
          "report-program": { create: (context) => ({ Program: (node) => context.report({ node, message: "found" }) }) }
        }
      }
    `,
    "package.json": JSON.stringify({ name: "repository", version: "^1.0.0" }),
    "a.js": "var unused"
  }

  it("should load a plugin outside the repository when it fails to load inside it, when using Codacy's patterns", () => {
    const dir = createProject(packageReadingPlugin)
    process.chdir(dir)

    deepEqual(
      patternIds({
        cwd: dir,
        useEslintrc: false,
        baseConfig: {
          plugins: ["reads-package-codacy-test"],
          rules: { "reads-package-codacy-test/report-program": "error" }
        }
      }),
      ["reads-package-codacy-test_report-program"]
    )
  })

  const brokenPlugin = {
    "node_modules/eslint-plugin-broken-codacy-test/package.json": JSON.stringify({
      name: "eslint-plugin-broken-codacy-test",
      main: "index.js"
    }),
    "node_modules/eslint-plugin-broken-codacy-test/index.js": "require(\"not-installed-codacy-test/compiler\")"
  }

  it("should lint without missing plugins and plugins that fail to load when using the repository configuration", () => {
    const dir = createProject({
      ...brokenPlugin,
      ".eslintrc.json": JSON.stringify({
        root: true,
        plugins: ["broken-codacy-test", "not-installed-codacy-test"],
        extends: ["plugin:broken-codacy-test/recommended", "plugin:not-installed-codacy-test/recommended"],
        rules: {
          "broken-codacy-test/some-rule": "error",
          "not-installed-codacy-test/some-rule": "error",
          "no-unused-vars": "error"
        }
      }),
      "a.js": "var unused"
    })

    deepEqual(patternIds({ cwd: dir }), ["no-unused-vars"])
  })

  it("should fail on a missing plugin when not using the repository configuration", () => {
    const dir = createProject({ "a.js": "var unused" })

    throws(
      () => patternIds({ cwd: dir, useEslintrc: false, baseConfig: { plugins: ["not-installed-codacy-test"] } }),
      /not-installed-codacy-test/
    )
  })
})
