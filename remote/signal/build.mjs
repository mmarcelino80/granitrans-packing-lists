// Build from the existing pinned esbuild. No downloads or extra dependencies.
import {createRequire} from 'node:module';
import {writeFile, mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const {build} = createRequire(new URL('../../worker/package.json', import.meta.url))('esbuild');
await mkdir(resolve(here, '.generated'), {recursive:true});

async function bundle(name) {
  const {outputFiles} = await build({
    absWorkingDir:here, entryPoints:[name + '.mjs'], write:false, bundle:true,
    platform:'browser', target:'es2022', format:'esm', keepNames:true, drop:['console'],
    plugins:[{
      name:'exclude-unused-extraction-bridge',
      setup(builder) {
        // security.mjs also imports the extraction UI as a static tagged string.
        // Mark only that unused module as pure so it disappears from the bundle.
        builder.onResolve({filter:/^\.\/auth-bridge\.mjs$/}, args => ({
          path:resolve(args.resolveDir, args.path), sideEffects:false,
        }));
      },
    }],
  });
  const result = outputFiles[0];
  if (name === 'worker' && /authBridgeScript|runtime-tests|\/extract|\/session-check|OPENAI|SESSION_SECRET|QuotaCounter|operator@example\.test|fixture\.mjs|accessFixture|console\./i.test(result.text)) {
    throw new Error('Conteúdo inesperado no pacote de sinalização.');
  }
  await writeFile(resolve(here,'.generated',name + '.mjs'), result.contents);
  console.log(name + '.mjs · ' + result.contents.length + ' bytes');
}
await bundle('worker');
if (process.argv.includes('--local')) await bundle('fixture');
