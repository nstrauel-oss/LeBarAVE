const fs = require("node:fs");
const path = require("node:path");
const { ESLint } = require("eslint");
const jsdoc = require("eslint-plugin-jsdoc");

const root = path.resolve(__dirname, "..");
const rules = {
  "jsdoc/require-jsdoc": ["error", {
    require: {
      ArrowFunctionExpression: true,
      FunctionDeclaration: true,
      FunctionExpression: true,
      MethodDefinition: true
    },
    contexts: [
      { context: "CallExpression > ArrowFunctionExpression", inlineCommentBlock: true },
      { context: "CallExpression > FunctionExpression", inlineCommentBlock: true }
    ]
  }],
  "jsdoc/require-description": "error",
  "jsdoc/require-param": ["error", { checkDestructured: true }],
  "jsdoc/require-param-description": "error",
  "jsdoc/check-param-names": "error",
  "jsdoc/require-returns": ["error", { forceRequireReturn: true, forceReturnsWithAsync: true }],
  "jsdoc/require-returns-description": "error",
  "jsdoc/check-tag-names": "error"
};

/**
 * Collects the inline JavaScript blocks that ESLint cannot discover in an HTML file.
 * @param {string} html - Full HTML document content.
 * @returns {string[]} Inline script contents in document order.
 */
function extractInlineScripts(html) {
  const scripts = [];
  const pattern = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    if (match[1].trim()) scripts.push(match[1]);
  }
  return scripts;
}

/**
 * Checks that each JSDoc parameter tag occupies its own comment line.
 * @param {string} source - JavaScript source text.
 * @param {string} filePath - File name used in diagnostic messages.
 * @returns {string[]} Formatting errors, if any.
 */
function checkParameterTagLines(source, filePath) {
  const errors = [];
  const comments = source.matchAll(/\/\*\*[\s\S]*?\*\//g);
  for (const commentMatch of comments) {
    const comment = commentMatch[0];
    const firstLine = source.slice(0, commentMatch.index).split(/\r?\n/).length;
    const lines = comment.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const tags = lines[index].match(/@param\b/g) || [];
      const content = lines[index].replace(/^\s*\*?\s*/, "");
      if (tags.length > 1 || (tags.length === 1 && !content.startsWith("@param "))) {
        errors.push(`${filePath}:${firstLine + index} must contain exactly one @param tag on its own line.`);
      }
    }
  }
  return errors;
}

/**
 * Collects JavaScript files under a source directory without descending into dependencies.
 * @param {string} directoryPath - Directory containing repository-owned JavaScript.
 * @returns {string[]} Paths to JavaScript files in this directory and its subdirectories.
 */
function collectJavaScriptFiles(directoryPath) {
  const files = [];
  for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
    const entryPath = path.join(directoryPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJavaScriptFiles(entryPath));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      files.push(entryPath);
    }
  }
  return files;
}

/**
 * Runs the JSDoc rules over application scripts, helpers, tests, and this checker.
 * @returns {Promise<void>} Resolves when documentation is valid; reports errors and sets a failing exit code otherwise.
 */
async function main() {
  const sources = [];
  const htmlPath = path.join(root, "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const inlineScripts = extractInlineScripts(html);
  for (let index = 0; index < inlineScripts.length; index += 1) {
    sources.push({
      filePath: `index.inline-${index + 1}.js`,
      text: inlineScripts[index]
    });
  }

  const codePaths = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".js")) {
      codePaths.push(path.join(root, entry.name));
    }
  }
  for (const directory of ["tests", "scripts"]) {
    codePaths.push(...collectJavaScriptFiles(path.join(root, directory)));
  }
  for (const filePath of codePaths) {
    sources.push({ filePath, text: fs.readFileSync(filePath, "utf8") });
  }

  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [{
      languageOptions: { ecmaVersion: 2022, sourceType: "script" },
      plugins: { jsdoc },
      rules
    }]
  });
  const failures = [];
  for (const source of sources) {
    const results = await eslint.lintText(source.text, { filePath: source.filePath });
    for (const result of results) {
      for (const message of result.messages) {
        failures.push(`${result.filePath}:${message.line}:${message.column} ${message.message} (${message.ruleId})`);
      }
    }
    failures.push(...checkParameterTagLines(source.text, source.filePath));
  }

  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
    return;
  }
  console.log(`JSDoc validation passed for ${sources.length} JavaScript sources.`);
}

/**
 * Reports an unexpected validator failure without masking its cause.
 * @param {Error} error - Error thrown while running ESLint or reading source files.
 * @returns {void} Writes the error and marks the process as failed.
 */
function reportFailure(error) {
  console.error(error);
  process.exitCode = 1;
}

main().catch(reportFailure);
