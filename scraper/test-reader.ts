import ZAI from 'z-ai-web-dev-sdk';

async function main() {
  const zai = await ZAI.create();
  const result = await zai.functions.invoke('page_reader', {
    url: 'https://www.behindthevoiceactors.com/tv-shows/Batman-The-Animated-Series/characters/',
  });
  console.log('STATUS:', result.status, 'CODE:', result.code);
  console.log('TITLE:', result.data?.title);
  const html = result.data?.html || '';
  console.log('HTML LENGTH:', html.length);
  console.log('FIRST 800 CHARS:', html.substring(0, 800));
  await Bun.write('/tmp/btas_page_reader.html', html);
}
main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
