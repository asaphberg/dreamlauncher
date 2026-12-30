# Dreamlauncher

Launcher (Electron) para o [PokeDream](https://pokedream.com.br/), com uma sessão do jogo e até 3 abas para outros sites.

## O que ele faz

- Aba fixa do PokeDream e até 3 abas para outros sites
- Uma sessão por aba, com login próprio, restaurada ao reabrir
- **Barra lateral**: Pokémon, dinheiro e hunt da conta; Pó de Pedra, Potential Stone e cada Essence Stone (mochila + Stash); e o bloco retrátil **Brokes em shiny**, com as bolas gastas em cada espécie shiny desde a última captura shiny dela, no mesmo número que o jogo guarda, com busca por nome e rolagem própria.
- **PokéData**: histórico, recordes, tasks, drops e efetividade de tipos por espécie
- **Tasks**, **Box** e **Bolsa** da conta aberta
- **Box**: mochila de Pokémon e Depósito juntos, com filtro por lugar
- **Bolsa**: mochila e Stash juntos, com filtros por tipo (itens de evoluir shiny, Colecionador, pedras, Codex, maestria e outros)
- **Codex**: marque as linhas e ligue o piloto; ele registra o que você já tem, tira do stash, refina, combina medalhas e vai caçar o que falta, recomeçando quando o refino quebra. Tem os mesmos filtros da tela do jogo: categoria, estado, grau, bônus e as favoritas (★)
- **Pilotos**: Auto Tasks, Auto Bestiário e Autoboost, sempre com o melhor Pokémon do time na frente
- **Autoshop**: escolha a poção, o revive e a bola, e a quantidade; ele compra na Loja do jogo quando acabar
- **XP/h** e mobs/h
- **Failsafe**: recarrega a tela que parou de registrar abates
- **Avisos no Discord**, pelo webhook que você configurar (todos começam desligados)

## Autoshop

- Começa desligado. Só compra os itens marcados, por ouro, na Loja do jogo; nunca usa diamante.
- "Quando restar" é o limite da mochila que dispara a compra (0 = só quando acabar). Cada compra vai até 50.000 unidades, o teto do jogo.
- Uma compra por vez, confirmada pela mochila. Se não chegar em 20 segundos, espera 10 minutos; depois de três seguidas sem confirmação, desliga e avisa.
- Dá para definir um valor de ouro que ele nunca gasta. Com pouco ouro, compra o que couber.
- A lista é de cada personagem e continua ligada quando o launcher reabre.

## Pilotos: Auto Tasks, Auto Bestiário e Autoboost

- Começam sempre parados. Usam o time que você montou e só trocam quem vai na frente: o que bate mais forte na hunt (efetividade vezes ataque, ou vezes nível se o jogo não informar o ataque de todos), com nível para entrar nela.
- **Auto Tasks**: escolha o elemento; ele faz as Linked Tasks que faltam, na ordem do jogo.
- **Auto Bestiário**: escolha o elemento; ele completa os três estágios de cada espécie, na ordem da Pokédex.
- **Autoboost**: escolha o Pokémon, até que +X, a hunt do Fragmento Universal (Secret Place ou The Garden) e a dupla. Ele junta o que falta, fabrica a Boost Stone garantida e usa, um nível por vez. Nunca usa a pedra que pode falhar. O ouro e os itens gastos não voltam; dá para definir um valor de ouro que ele nunca gasta.
- **Só um piloto por tela**, contando o do Codex. Ligar um para o que estava trabalhando ali, com aviso, e o novo só começa depois que o anterior devolve os ajustes do jogo. As outras telas não são afetadas, e o Autoshop pode ficar ligado.
- Enquanto trabalha, desliga a rotação de hunts e, no Autoboost, tira da venda automática o que o Boost usa. Quando para, devolve como estava.
- Trocar de hunt na mão para o piloto. Se o time todo cair, se a hunt ficar 10 minutos sem avançar ou se faltar nível, ele deixa essa hunt de lado por um tempo e faz a próxima. Três pedidos seguidos sem confirmação param tudo.
- Ao terminar, volta para a hunt em que você estava.

## Piloto do Codex

- Começa sempre parado e usa os mesmos comandos da tela do Codex.
- **Linhas marcadas:** corre atrás. Caça, refina, combina e entrega até completar. A linha completa se desmarca sozinha, mesmo com o piloto desligado, e isso fica no registro.
- **Linhas desmarcadas:** usa só o que você já tem, sem caçar. Registra o que está pronto (item, medalha e Pokémon, com as mesmas proteções das marcadas) e combina e refina as medalhas que servem, mas não Pokémon nem relíquias. O que uma linha marcada ainda pode usar fica guardado para ela. Dá para desligar no painel, em "Registrar o que já tenho nas desmarcadas".
  - As medalhas são refinadas uma por vez, da maior chance para a menor, tirando do stash se precisar. Se quebrar, ele tenta com a próxima que você tiver.
  - Combina 4 medalhas iguais em 1 do grau de cima, em cadeia se precisar (bronze até diamante). Vem primeiro onde a linha não pede refino, porque aí o registro é certo. Para refinar depois, só combina com 10% de chance ou mais. Trancadas, refinadas, presas, reservadas e as que as marcadas usam ficam de fora. Dá para desligar em "Combinar medalhas nas desmarcadas".
  - Só tenta com Pó de Pedra para ir até o fim, guardando o pó da tentativa mais cara das marcadas, e não quebra stones para isso.
  - "Refinar medalhas nas desmarcadas" limita até que refino ele vai: qualquer, +7, +5, +3 ou nenhum.
- Sem nenhuma linha marcada, ou com todas completas, continua ligado registrando o que você ganhar jogando. Nessa hora ele devolve os ajustes do jogo, e você troca de hunt à vontade.
- A coluna da direita fica sempre à vista: o que ele faz agora, a fila das linhas marcadas na ordem em que vai seguir, as paradas com o motivo e o registro. Clicar em uma linha da fila mostra ela na lista. A fila é a previsão com o que se sabe na hora: muda quando algo cai, quebra ou é marcado.
- O que é entregue ou quebra no refino não volta.
- Nunca usa Pokémon do time, de times salvos, trancados, com estrela, com item, com melhoria, trabalhadores, emprestados, Megas da Torre ou acima do nível escolhido.
- Entre os que servem, gasta sempre o de pior tier, somando mochila e Depósito, e não deixa uma vaga livre levar o único que servia em outra.
- Shiny só é usado em linha que pede shiny, sempre o de pior tier que a linha aceita, somando mochila e Depósito; shiny acima de T3 (T2, T1, A, S, S+) nunca é usado. Quando falta um, caça nas hunts desse mesmo pior tier. Dá para desligar no painel. Pokémon do Depósito só entra se você ligar a opção.
- Sem Pó de Pedra, quebra todas as stones que sobram na mochila e no stash, menos os tipos que as linhas marcadas ainda pedem e as trancadas.
- Falta uma medalha? Se houver 4 iguais do grau de baixo na mochila ou no stash, combina (em cadeia, se precisar: 16 de bronze viram 1 de ouro). Durante a caça, combina assim que juntar 4. Não usa as trancadas, as refinadas, as presas, as reservadas nem as que outra linha marcada pede; as de linhas não marcadas podem ser usadas. Shiny só combina com shiny. Só combina nos graus em que o jogo informa 100% de chance e nenhum custo em ouro; fora disso, avisa e só caça.
- Enquanto trabalha, muda no jogo só o que atrapalha a linha: tira o item da venda automática, ajusta o filtro de venda e a captura de Pokémon e desliga a rotação de hunts. O filtro de venda e a captura seguem só a hunt em que ele está: baixam antes de ir caçar o Pokémon que a linha pede e voltam antes de sair, mesmo com outras linhas marcadas. Quando para, devolve tudo como estava. Se o launcher for fechado antes, devolve na próxima vez que o personagem entrar.
- Não faz os 4 materiais da linha Penetração: Hazard, que não caem nas hunts comuns.
- A origem dos itens (`assets/codex-sources.json`) foi copiada da tabela do jogo; se o jogo mudar os drops, o arquivo precisa ser atualizado.
- Para sozinho se você trocar de hunt ou de personagem, ou se três pedidos seguidos ficarem sem confirmação.
- As linhas marcadas ficam em `codex.json`, na pasta de dados do Dreamlauncher.

Automatizar pode ir contra as regras do PokeDream. Confira as regras antes de usar.

## O que fica no computador

Histórico, recordes e configurações ficam em `%APPDATA%/dreamlauncher/`. O Dreamlauncher não envia estatísticas, não tem ranking e não se atualiza sozinho.

Ele usa a internet para abrir o jogo e os sites das abas, carregar as imagens dos Pokémon e dos itens e enviar os avisos ao seu webhook, quando você configura um.

A pasta guarda os seus logins: nunca compartilhe os arquivos dela.

## Instalar no Windows

Baixe `Dreamlauncher-Windows-x64.exe` na [página de versões](../../releases/latest) e abra. O instalador não é assinado, então o Windows pode avisar que não conhece o programa: clique em **Mais informações** e em **Executar assim mesmo**.

## Rodar pelo código

```bash
npm install
npm start
```

## Gerar o instalador

```bash
npm run dist
```

O arquivo sai na pasta `dist/`. Para um executável único, que abre direto sem instalar, use `npm run exe`.

Só um Dreamlauncher abre por vez: abrir de novo traz para a frente o que já está aberto. `--user-data-dir=<pasta>` abre outro separado, com dados próprios.

## Conferir o código

```bash
npm run check
npm test
```

## Tabela de tipos

`assets/pokemon-combat.json` traz 18 tipos, 240 espécies e as relações entre eles. Se o jogo mudar algum tipo, corrija esse arquivo.

## Crédito e licença

Baseado no [PokeDreamLauncher](https://github.com/marcos3777/PokeDreamLauncher), de marcos3777, versão 2.0.25, publicado sob a licença MIT. O Dreamlauncher mantém a mesma licença (veja `LICENSE`). Projeto da comunidade, sem vínculo oficial com o PokeDream.
