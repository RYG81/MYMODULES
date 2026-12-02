'use strict';

/*
 * Where the site's JSON lives.
 *
 * Every menu, model list and band of defaults in this app comes from a file in `data/`, which
 * normally sits next to `server.js`. That assumption is fine on a laptop and wrong everywhere else:
 * a packaged build, a read-only bundle, a container with the folder mounted somewhere else. When the
 * assumption fails the runtime's own answer is a line like
 *
 *     ENOENT: no such file or directory, open '/var/task/data/options.json'
 *
 * which tells the person reading it nothing they can act on. So the location is decided in one
 * place, an override exists for the cases that need it, and a missing file raises one sentence
 * naming a relative path and what to do about it.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ENV = 'ASB_STUDIO_CONFIG_DIR';

// The writable state (sessions, downloaded models, plans) has its own folder — see lib/app_data.
// This is the read-mostly catalog that ships with the app.
function directories() {
  const explicit = process.env[ENV];
  if (explicit) return [path.resolve(explicit)];
  const runtime = process.env.ASB_STUDIO_CATALOG_DIR;
  const candidates = runtime ? [path.resolve(runtime)] : [path.join(ROOT, 'data'), path.join(process.cwd(), 'data')];
  return candidates.filter((dir, index) => candidates.indexOf(dir) === index);
}

// The file if it is there, otherwise the first place it was looked for — so the error can say
// where. Never an absolute path in the message itself.
function file(name) {
  for (const dir of directories()) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(directories()[0], name);
}

function missing(name) {
  const error = new Error(`Missing data/${name}`);
  error.statusCode = 503;
  error.code = 'data-missing';
  error.file = `data/${name}`;
  error.userMessage = `This copy of the app is missing ${error.file}, so its menus and defaults cannot load. `
    + 'Ship the whole project folder (data included), or point ASB_STUDIO_CONFIG_DIR at a folder that has it.';
  return error;
}

// A missing file is a configuration problem, not a crash; anything else (bad JSON, a permission)
// keeps its own error so the log still says what really happened.
function classify(error, name) {
  if (error && error.code === 'ENOENT') return missing(name);
  if (error instanceof SyntaxError) {
    const broken = Object.assign(new Error(`data/${name} is not valid JSON: ${error.message}`), {
      statusCode: 500,
      code: 'data-broken',
      file: `data/${name}`,
      userMessage: `The file data/${name} is not valid JSON, so the app cannot read it. Restore it from the repository.`,
    });
    return broken;
  }
  return error;
}

async function read(name) {
  const target = file(name);
  let text;
  try {
    text = await fsp.readFile(target, 'utf8');
  } catch (error) {
    throw classify(error, name);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw classify(error, name);
  }
}

function readSync(name) {
  const target = file(name);
  let text;
  try {
    text = fs.readFileSync(target, 'utf8');
  } catch (error) {
    throw classify(error, name);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw classify(error, name);
  }
}

// For a module that has to write one of these files (a saved layout, a workflow binding).
function writable(name) {
  return file(name);
}

// The folder itself, for a feature that writes into a subfolder of it.
function directory() {
  return directories()[0];
}

// What is not there, for a startup line that says so before anyone opens the page.
function absent(names) {
  return names.filter((name) => !fs.existsSync(file(name)));
}

module.exports = { ENV, directories, directory, file, read, readSync, writable, absent, missing };
