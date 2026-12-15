---
title: "o scale-to-zero que nunca acontecia: o mebrifa e o limite do neon free"
date: 2026-12-15
description: o banco do mebrifa estava consumindo o plano free dormindo quase nunca. 81,8 de 100 CU-hours em 14 de dezembro, milhares de acordadas por dia vindas de workers, health check e abas escondidas, e correções difíceis de ver em gráfico de CPU.
---

O [Mebrifa](https://mebrifa.wired.rs) roda com Bun e Hono de um lado e PostgreSQL na Neon do outro. O banco está no plano free, com o compute fixo em 0,25 CU. Isso bastava para o tráfego atual, desde que uma propriedade específica do plano fosse respeitada: o compute dorme depois de 5 minutos sem atividade.

Em 14 de dezembro, ele tinha consumido cerca de 81,8 das 100 CU-hours do mês. Restavam aproximadamente 18,2. Se continuasse acordado o tempo todo, a conta era simples: 0,25 CU vezes 24 horas dá 6 CU-hours por dia, então 18,2 durariam perto de 3 dias.

Não era um pico isolado. Era um sistema inteiro acordando o banco antes que ele conseguisse dormir.

## o problema não era tráfego, era acordar o banco

No Neon free, o orçamento é medido em CU-hours: o tamanho do compute multiplicado pelo tempo acordado, com teto de 100 por mês. O scale-to-zero é o mecanismo que transforma esse orçamento em algo administrável para um app pequeno. Se nada acontece por 5 minutos, o compute suspende e deixa de consumir. Se algo acontece a cada 30 segundos, ele nunca suspende.

E tinha muita coisa acontecendo a cada 30 segundos.

| fonte da acordada | cadência antiga | acordadas por dia |
|---|---:|---:|
| worker de e-mail | a cada 30 segundos | 2.880 |
| blackbox do Prometheus na home pública | a cada 30 segundos | 2.880 |
| worker de exclusão de conta e storage | a cada 5 minutos | 288 |
| limpeza de Natal | a cada hora | 24 |

A isso se somavam rotas anônimas que podiam tocar o banco, como home, OG e challenge, e o `/api/me` lendo a configuração de Natal com um cache de apenas 5 segundos. Para completar, abas escondidas do navegador continuavam pedindo dados em segundo plano: e-mail no Admin, mensagens, votação e listeners de notificação. Nenhuma dessas fontes sozinha parecia um problema. Juntas, elas formavam um cron distribuído que acordava o PostgreSQL milhares de vezes por dia.

A primeira lição foi trocar a pergunta. Em vez de "qual query está pesada?", passei a perguntar "quantas vezes por dia alguém acorda o compute sem precisar?".

## workers por evento e prazo, não por relógio fixo

O primeiro conjunto de correções mexeu nos workers de fundo. Em vez de vários timers independentes, cada fila com o seu intervalo, agora existe um worker compartilhado orientado a eventos.

Quando uma fila está parada, ela dorme. Ela só volta quando alguma coisa a cutuca, ou quando uma passada geral de recuperação roda, a cada 6 horas, para recolher qualquer trabalho que tenha ficado para trás. Isso muda a natureza do gasto: o estado ocioso deixa de ser "checar a cada minuto se há trabalho" e passa a ser "esperar até existir um motivo".

As exceções são deliberadas e com prazo:

- **e-mail ativo continua em cadência de 30 segundos**, porque fila com mensagem para enviar é trabalho real e curto. Quando o envio esbarra em quota, o retry passa a usar um prazo de retomada salvo no banco (`resumeAt`), em vez de martelar a cada 30 segundos. No handover de um deploy, a cadência se mantém por 2 minutos, para não perder a janela da troca.
- **exclusão de conta e limpeza de storage usam os prazos reais de retry**, com piso de 5 minutos. Logo depois de uma exclusão nova, há uma nova passada rápida em 5 minutos. Se ainda restam tombstones, o ritmo cai para horário.
- **a limpeza de Natal agenda pela expiração mais próxima**: 7 dias para checkout abandonado e 90 dias para texto de denúncia. Se nada expira por dias, não há por que acordar o banco de hora em hora para confirmar isso.

A abstração certa deixou de ser o intervalo e passou a ser o deadline. Um timer fixo pergunta "já passou o meu intervalo?". Um deadline pergunta "existe algum trabalho vencendo em breve?".

## rota pública que não acorda o banco

A segunda parte foi tirar o banco do caminho de quem não precisava dele.

O monitor do Prometheus deixou de sondar a home pública `/` a cada 30 segundos e passou a usar `/healthz`, uma rota que responde sem tocar no banco. Um health check que acorda o banco para dizer que está tudo bem estava pagando o custo mais caro do sistema justamente para evitar pagar qualquer custo.

As rotas públicas de challenge e OG passaram a compartilhar um snapshot em processo de 60 segundos. O HTTP também respeita esse teto, inclusive na virada do minuto, e o Admin tem invalidação local quando muda algo. Os reels ganharam um snapshot próprio de 15 minutos. E, detalhe importante, challenge e reels públicos agora ignoram a busca de sessão no banco mesmo quando a requisição traz um cookie: são rotas públicas, e pagar uma consulta de sessão nelas era custo sem benefício.

O preço dessa escolha é staleness limitada e explícita: até 60 segundos no challenge, até 15 minutos nos reels. Nem todo cache foi alongado. A chave do modo de Natal continuou com 5 segundos de propósito, porque é uma garantia operacional que precisava valer rápido. Cache, aqui, virou uma decisão por rota sobre quanta defasagem cada tela tolera.

## aba escondida também é um cliente pedindo

A terceira parte foi no navegador, porque foi lá que encontrei acordadas que o servidor não conseguia evitar.

Uma aba aberta e esquecida continuava consultando como se estivesse em uso. As correções seguiram a mesma ideia nos quatro lugares:

- **e-mail no Admin** pausa quando a aba fica oculta e só volta a perguntar enquanto está enviando algo ou caminhando para o `resumeAt`.
- **Mensagens** mantém os 30 segundos enquanto a tela está ativa e visível. Depois de um período ocioso, recua para 15 minutos. Interação ou retorno da aba acordam o ciclo na hora, e a paginação preenche os buracos antes de marcar qualquer coisa como lida, para o backoff não virar perda de mensagem.
- **votação** pula retries com a aba oculta, com backoff e deduplicação.
- **listeners de notificação** passaram a ser limpos no desmonte dos componentes, em vez de acumular assinaturas vivas pedindo dados para sempre.

Nada disso muda o que o usuário vê em uso normal. Muda apenas o que uma aba esquecida faz às 3 da manhã.

## o resultado medido (e o que ele não prova)

Foram dois deploys: o primeiro com o worker novo e os caches públicos, o segundo com o agendamento por deadline e o polling do navegador. A suíte passou de 583 para 589 testes entre um e outro. Não houve migration, não houve mudança de dados, nenhuma feature foi removida e nenhum plano pago entrou na história.

O efeito teórico sobre a manutenção ociosa é fácil de calcular. Se o compute ficasse acordado o mês inteiro a 0,25 CU, seriam 180 CU-hours por mês só de existir. Se as únicas acordadas fossem a passada de recuperação a cada 6 horas, com o compute dormindo cerca de 5 minutos depois de cada uma, o custo cairia para aproximadamente 2,5 CU-hours por mês. É uma redução de 98,6% nesse componente teórico de manutenção ociosa. Importante: esse número não é economia medida de conta inteira, é a conta do cenário idealizado.

A medição depois do segundo deploy foi mais modesta e, por isso mesmo, mais crível. A metadata do Neon saiu de 82,2833 para 82,6958 CU-hours até a atualização de métrica das 08:05 de 15 de dezembro: um avanço de apenas 0,4125, equivalente a cerca de 1h39 de compute acordado a 0,25 CU, ou um ritmo perto de 0,71 CU-hour por dia. Restavam 17,30 CU-hours e o compute estava idle na checagem.

Ainda assim, é um sinal, não uma garantia. As métricas do Neon têm atraso, e em 15 de dezembro faltavam 17 dias para a renovação de 1º de janeiro. O ritmo observado cabia com folga nesse resto de mês, mas tráfego real, um pico de e-mails ou um deploy na hora errada podem mudar a conta. O que dá para afirmar é menos e mais importante: o consumo deixou de ser estrutural.

## acordar um banco suspenso não é grátis

As trocas foram claras. Um compute suspenso demora algumas centenas de milissegundos para acordar, então a primeira consulta depois de um período parado paga esse atraso. Snapshots públicos têm defasagem limitada por desenho. E agendar por deadline é mais complexo do que um `setInterval`: é preciso saber qual é o próximo vencimento de cada fila, o que guardar no banco e o que pode esperar a passada de recuperação.

Em compensação, o comportamento ocioso do app passou a combinar com o comportamento ocioso do banco. Antes, cada subsistema tinha o seu relógio, e todos eles tocavam antes dos 5 minutos de silêncio que a Neon pede para dormir.

## o que eu levo daqui

- **Conte acordadas por dia antes de otimizar queries.** Um `SELECT` barato rodado 2.880 vezes ao dia vence qualquer otimização de índice.
- **Health check não toca no banco.** `/healthz` responde sem query. Se a checagem acorda o recurso que ela vigia, ela vira parte do problema.
- **Agende por deadline, não por intervalo.** E-mail enviando merece 30 segundos. Fila vazia merece silêncio até a próxima expiração real.
- **Pausa o que o navegador faz escondido.** Aba oculta com polling é um cliente que ninguém vê consumindo orçamento.
- **Rota pública não paga sessão.** Snapshot curto e rota anônima sem lookup de sessão tiram o banco do caminho do tráfego que nem precisa de identidade.

O scale-to-zero do Neon funciona. Ele só exige que o resto do sistema aceite dormir junto. No Mebrifa, ninguém tinha desligado a função. Só faltava parar de acordar o banco a cada 30 segundos para descobrir que não havia nada para fazer.
