'use strict';

// Um piloto por tela. Ligar um desliga o outro, e o novo só age depois que o anterior devolveu o que tinha mudado no jogo.
function createPilotLock() {
  const sides = [];
  return {
    // side = { name, label(slot), running(slot), idle(slot, characterId), stop(slot, reason), note } — note: por que os outros esperam por ele
    join(side) { sides.push(side); },
    take(name, slot, label) {
      for (const side of sides) if (side.name !== name && side.running(slot)) side.stop(slot, `Você ligou o ${label}, então o ${side.label(slot)} parou. Só um piloto trabalha por vez em cada tela.`);
    },
    // '' = pode agir. Só vale para quem está ligado: quem parou devolve os ajustes sem esperar ninguém.
    waiting(name, slot, characterId) {
      const other = sides.find((side) => side.name !== name && !side.idle(slot, characterId));
      return other ? other.note || `O ${other.label(slot)} está terminando e devolvendo os ajustes do jogo.` : '';
    },
  };
}

module.exports = { createPilotLock };
