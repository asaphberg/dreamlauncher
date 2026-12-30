'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  buildDiscordPayload,
  collectRareDrops,
  createDiscordNotifier,
  eventEnabled,
  isDiscordWebhookUrl,
  isMythicPokemon,
  normalizeDiscordUserId,
  normalizeDiscordNotifications,
} = require('../discord-notifications');

const WEBHOOK = 'https://discord.com/api/webhooks/9876543210/critical_token-XYZ';

test('aceita somente endpoints oficiais de webhook do Discord', () => {
  assert.equal(isDiscordWebhookUrl(WEBHOOK), true);
  assert.equal(isDiscordWebhookUrl('http://discord.com/api/webhooks/1/token'), false);
  assert.equal(isDiscordWebhookUrl('https://example.com/api/webhooks/1/token'), false);
  assert.equal(isDiscordWebhookUrl('https://discord.com/channels/1/2'), false);
});

test('aceita somente IDs numéricos de usuário do Discord', () => {
  assert.equal(normalizeDiscordUserId(' 123456789012345678 '), '123456789012345678');
  assert.equal(normalizeDiscordUserId('123'), '');
  assert.equal(normalizeDiscordUserId('12345678901234567x'), '');
});

test('todos os avisos nascem desligados e exigem o webhook da própria pessoa', () => {
  const keys = ['shinyCaptures','mythicCaptures','rareDrops','taskCompletions','partyDeaths','repeatedStalls'];
  const on = Object.fromEntries(keys.map((key) => [key, true]));
  const initial = normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK });
  const withoutWebhook = normalizeDiscordNotifications(on);
  const enabled = normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK, ...on });
  for (const key of keys) {
    assert.equal(initial[key], false, key);
    assert.equal(withoutWebhook[key], false, key);
    assert.equal(enabled[key], true, key);
  }
});

test('cada aviso respeita a própria opção', () => {
  const only = (key) => normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK, [key]:true });
  const shiny = { kind:'pokemon_capture', pokemon:{ species:'Gastly', shiny:true } };
  const mythic = { kind:'pokemon_capture', pokemon:{ species:'Grimer', shiny:false, essence:'Mythic' } };
  assert.equal(eventEnabled(shiny, only('shinyCaptures')), true);
  assert.equal(eventEnabled(shiny, only('mythicCaptures')), false);
  assert.equal(eventEnabled(mythic, only('mythicCaptures')), true);
  assert.equal(eventEnabled(mythic, only('shinyCaptures')), false);
  for (const [kind, key] of [['rare_drop','rareDrops'],['party_death','partyDeaths'],['repeated_stall','repeatedStalls'],['task_completed','taskCompletions']]) {
    assert.equal(eventEnabled({ kind }, only(key)), true, kind);
    assert.equal(eventEnabled({ kind }, only('shinyCaptures')), false, kind);
    assert.equal(eventEnabled({ kind }, Object.assign({}, only(key), { criticalWebhookUrl:'' })), false, kind);
  }
});

test('o envio vai somente para o webhook configurado', async () => {
  const calls = [];
  // Envio simulado: nenhum teste pode chamar o Discord de verdade.
  const request = (url, _options, onResponse) => {
    const req = { setTimeout() {}, on() { return req; }, end(data) {
      calls.push({ url:String(url), body:JSON.parse(data.toString()) });
      onResponse({ statusCode:204, resume() {}, on(name, done) { if (name === 'end') setImmediate(done); } });
    } };
    return req;
  };
  const settings = normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK, rareDrops:true });
  const notifier = createDiscordNotifier(() => settings, { request });
  assert.equal((await notifier.notify({ kind:'rare_drop', itemName:'Green Queen Ear', count:1 })).ok, true);
  await notifier.notify({ kind:'party_death', pokemon:{ species:'Starmie' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, WEBHOOK);
  assert.equal(calls[0].body.username, 'Dreamlauncher');
});

test('detecta item raro e associa o Pokémon morto na mesma posição', () => {
  const drops = collectRareDrops([
    { t:'kill', x:12, y:8, species:'Nidorina' },
    { t:'loot', x:12, y:8, items:[{ id:'green_queen_ear', count:2 }, { id:'bottle_of_poison', count:5 }] },
  ]);
  assert.deepEqual(drops, [{
    kind:'rare_drop', itemId:'green_queen_ear', itemName:'Green Queen Ear', count:2, species:'Nidorina',
  }]);
});

test('captura shiny e Mythic vira um único embed com tier, potência e personagem', () => {
  const settings = normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK, shinyCaptures:true, mythicCaptures:true });
  const pokemon = { species:'Grimer', shiny:true, essence:'Mythic', potential:91, level:17, caughtBall:'ultra_ball' };
  assert.equal(isMythicPokemon(pokemon), true);
  const payload = buildDiscordPayload({ kind:'pokemon_capture', characterName:'Treinador', pokemon, at:1000 }, settings);
  assert.match(payload.embeds[0].title, /Shiny \+ Mythic/);
  assert.match(payload.embeds[0].description, /Treinador/);
  assert.deepEqual(payload.embeds[0].fields.map((field) => field.name), ['Nível', 'Potência', 'Tier', 'Capturado com']);
});

test('alertas pessoais mencionam o usuário somente quando o ID foi configurado', () => {
  const settings = normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK });
  const death = buildDiscordPayload({ kind:'party_death', characterName:'Misty', pokemon:{ species:'Starmie', level:50, potential:88 } }, settings);
  const mentionedSettings = normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK, discordUserId:'123456789012345678' });
  const stall = buildDiscordPayload({ kind:'repeated_stall', characterName:'Brock', attempts:2, timeoutSeconds:30 }, mentionedSettings);
  assert.match(death.embeds[0].description, /Starmie.*Misty/);
  assert.equal(death.content, undefined);
  assert.deepEqual(death.allowed_mentions, { parse:[] });
  assert.match(stall.embeds[0].description, /2ª vez/);
  assert.equal(stall.embeds[0].fields[0].value, '30 segundos');
  assert.equal(stall.content, '<@123456789012345678>');
  assert.deepEqual(stall.allowed_mentions, { parse:[], users:['123456789012345678'] });
});

test('conquistas e drops também incluem a menção configurada', () => {
  const settings = normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK, rareDrops:true, discordUserId:'123456789012345678' });
  const payload = buildDiscordPayload({ kind:'rare_drop', itemName:'Green Queen Ear', count:1 }, settings);
  assert.equal(payload.content, '<@123456789012345678>');
  assert.deepEqual(payload.allowed_mentions, { parse:[], users:['123456789012345678'] });
});

test('conclusão de Task gera aviso no webhook de alertas', () => {
  const settings = normalizeDiscordNotifications({ criticalWebhookUrl:WEBHOOK, taskCompletions:true });
  const payload = buildDiscordPayload({
    kind:'task_completed', characterName:'Misty', species:'Starmie', trackLabel:'Água', target:4000, completed:1,
  }, settings);
  assert.match(payload.embeds[0].title, /Task concluída/);
  assert.match(payload.embeds[0].description, /Starmie.*Misty/);
  assert.equal(payload.embeds[0].fields[0].value, 'Água');
  assert.equal(payload.embeds[0].fields[1].value, '4.000 abates');
});

test('launcher usa somente o webhook local e não traz canal embutido', () => {
  const root = path.join(__dirname, '..');
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const config = fs.readFileSync(path.join(root, 'config.html'), 'utf8');
  assert.match(main, /createDiscordNotifier/);
  assert.match(main, /hasOwnProperty\.call\(preferences, 'taskCompletions'\)/);
  assert.doesNotMatch(main, /discord\.com\/api\/webhooks/);
  assert.match(config, /id="notifications-critical-webhook"/);
  assert.match(config, /id="notifications-discord-user-id"/);
  for (const id of ['tasks','shiny','mythic','rare-drops','deaths','stalls']) assert.ok(config.includes(`id="notifications-${id}"`), id);
  assert.doesNotMatch(config, /id="notifications-critical-enabled"|id="notifications-enabled"/);
  assert.doesNotMatch(config + main, /notifications-test|allowDiscordTest/);
  assert.match(main, /ipcMain\.handle\('testDiscordNotifications',[\s\S]*?if \(!discordNotifications\.criticalWebhookUrl\) throw[\s\S]*?discordNotifier\.notify\(\{ kind:'test'/);
});
