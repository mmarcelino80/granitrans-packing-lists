// Compile an isolated entry point without editing or embedding deployed settings.
import {createRequire} from 'node:module';
import {writeFile, mkdir} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const {build} = createRequire(new URL('../../worker/package.json', import.meta.url))('esbuild');

export async function bundle({test = false, lowTrial = null} = {}) {
  if (lowTrial !== null && (Object.keys(lowTrial).sort().join() !== '001.jpeg,002.jpeg,003.jpeg,synthetic'
    || new Set(Object.values(lowTrial)).size !== 4
    || !Object.values(lowTrial).every(v => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v)))) {
    throw Error('Manifesto privado inválido.');
  }
  let matches = 0;
  const {outputFiles} = await build({
    define:{__LOW_MANIFEST__:JSON.stringify(lowTrial)},
    absWorkingDir:here, write:false, bundle:true,
    stdin:{
      contents:test ? "export {createTrialHandler, TrialLimit} from './worker.mjs';"
        : "export {default, TrialLimit} from './worker.mjs';",
      resolveDir:here, sourcefile:'trial-entry.mjs',
    },
    platform:'browser', target:'es2022', format:'esm', keepNames:true, drop:['console'],
    plugins:[{
      name:'trial-quotas',
      setup(builder) {
        builder.onResolve({filter:/^\.\/security\.mjs$/}, args => {
          if (args.importer !== resolve(here,'../../worker/index.mjs')) return;
          matches++;
          return {path:resolve(here, 'quota.mjs')};
        });
      },
    }],
  });
  const result = outputFiles[0];
  if (matches !== 1 || !result.text.includes('trial.internal/reserve')
    || /runtime-tests|operator@example\.test|fixture\.mjs|accessFixture|console\./i.test(result.text)) {
    throw Error('Compilação do ensaio não confirmada.');
  }
  return result.contents;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const data = await bundle();
  await mkdir(resolve(here, '.generated'), {recursive:true});
  await writeFile(resolve(here, '.generated/worker.mjs'), data);
  console.log('Ensaio · worker.mjs · ' + data.length + ' bytes');
}
