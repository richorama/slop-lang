import { name, signature, initial } from './entry.mjs';
import { invoke } from './invoke.mjs';

const args = document.querySelector('#args');
const result = document.querySelector('#result');
document.title = name + ' · slop-lang';
document.querySelector('#name').textContent = name;
document.querySelector('#signature').textContent = signature;
args.value = initial;
document.querySelector('button').disabled = false;
document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault();
  const { body } = await invoke(args.value);
  result.textContent = JSON.stringify(JSON.parse(body), null, 2);
});
