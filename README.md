# Mnemo

Interface local e API em Rust para o **backend oficial do Anki**. O pacote
`anki==26.9.4` expõe o núcleo Rust do Anki através de um processo Python interno,
sem interface gráfica e sem depender do Anki Desktop aberto.

```text
Interface HTML/CSS/JS e clientes HTTP
                 ↓
         API Rust / Axum
                 ↓ JSON-lines privado
  Adaptador Python + pacote oficial anki
                 ↓
      Backend Rust oficial do Anki
                 ↓
 Coleções SQLite, revlog e mídia nativos
```

O Anki calcula a fila, a elegibilidade dos cartões, os estados de cada botão,
aprendizagem, reaprendizagem, calendário e histórico. O Mnemo não implementa
fórmulas ou seleção próprias de repetição espaçada.

Coleções novas ou vazias usam as **mesmas opções verificadas no Anki Desktop do
usuário**, pelo agendador clássico nativo do Anki (SM-2), com FSRS desativado:

- Aprendizagem: **1 e 10 minutos**; reaprendizagem: **10 minutos**.
- Graduação em Bom: **1 dia**; Fácil: **4 dias**.
- Limites: **100 novos cartões** e **500 revisões por dia**.
- Facilidade inicial: **250%**; multiplicadores Fácil **1,3**, Difícil **1,2** e
  intervalo **1,0**; intervalo máximo **36.500 dias**.

Essas opções foram conferidas no preset Default do Anki Desktop em 28/11/2026;
não são uma alegação de que todo Anki recém-instalado tenha os mesmos limites.
Na primeira revisão, Errei, Difícil e Bom retornam os rótulos nativos
**<1m**, **<6m** e **<10m**. Fácil está configurado para quatro dias, mas o fuzz
nativo pode variar a previsão exibida. Não há intervalos calculados pela interface.

Não há migração de coleções com conteúdo: elas mantêm suas configurações nativas,
inclusive FSRS quando vierem assim de uma importação. O campo `engine` nas
respostas do perfil identifica o agendador efetivo (`scheduler=sm2` ou
`scheduler=fsrs`); o healthcheck global identifica somente a versão do Anki.

## Executar com mise

Requer mise e ferramentas de compilação de Rust. A configuração atual é voltada
a Linux/macOS. Rust, Python, uv e Node têm versões fixadas em `mise.toml`.
Node é usado somente pelas ferramentas de desenvolvimento e testes de navegador.

```sh
mise trust
mise install
cp .env.example .env
```

Preencha `MNEMO_API_KEY` com pelo menos 32 caracteres sem espaços; por exemplo,
gere uma chave com `openssl rand -hex 32`. O mise carrega `.env`, ignorado pelo
Git. Não é necessário PostgreSQL nem container de banco.

```sh
mise run dev
```

Abra **http://127.0.0.1:3000**. A tarefa executa `uv sync --frozen`, compila Rust
e inicia o worker. Python e suas dependências ficam em `.venv/`. A geração de voz usa
`edge-tts==7.3.1`, já incluído também nas imagens Docker.

```sh
mise run fmt
mise run check
mise run test
mise run test:integration
mise run browser:install # Uma vez: instala Chromium para os testes
mise run test:browser
```

Os testes usam o pacote oficial, coleções temporárias e mídia temporária; não
modificam `data/`. `uv.lock`, `Cargo.lock` e `package-lock.json` fixam as dependências.
Os testes Playwright iniciam seu próprio servidor, com coleções temporárias e
porta 3211 (configurável com `MNEMO_TEST_PORT`); não reutilizam o servidor de uso
pessoal. Falhas salvam screenshots e traces em `test-results/`.
Os testes de processo interrompem o worker real antes/depois do commit e
exercitam timeout e desconexão HTTP. As barreiras são exclusivas dos fixtures
em `tests/fixtures/`, sem operações de teste expostas na API.
Os testes novos cobrem restauração interrompida/corrompida, edição concorrente,
suspensão, desfazer com falha após commit e ida e volta de coleção/mídia pelo
backend oficial. Em Linux, o teste de longo prazo compila um pequeno shim C de
relógio (`cc` necessário) que avança também o relógio do Rust nativo, preservando
os timers monotônicos: virada do dia, limites diários, aprendizagem e 60 dias de
atraso. Em outros ambientes esse teste é marcado como ignorado.
Uma coleção FSRS congelada em `tests/fixtures/collections/` serve de contrato para
futuras atualizações do pacote Anki; ela não deve ser regenerada para esconder
incompatibilidades. Antes de atualizar dependências, crie um backup e execute os
checks e testes. Ainda não há uma matriz de versões diferentes do Anki.

## Interface e explicações

A home é dedicada à revisão. A biblioteca e suas ações ficam em **Frases**
(`/frases`), acessível pela navegação principal. A revisão mantém áudio, frase,
tradução e avaliações, sem instruções ou atalhos escritos na tela; os atalhos
continuam funcionando.

Após adicionar uma frase, o formulário permanece aberto, limpa frase, tradução,
explicação e arquivo de áudio e volta o foco ao primeiro campo. O baralho, a voz,
a velocidade e a opção de geração automática são mantidos para o próximo cadastro.
Falhas conservam o conteúdo para tentar novamente.

O cadastro e a edição oferecem **Explicação (opcional)**, com até 2.000 caracteres.
Ao revelar a resposta, ela aparece em um bloco separado abaixo da tradução.
O Mnemo grava tradução e explicação juntas no **campo Answer do Anki**: a tradução
primeiro, seguida de um bloco HTML estilizado com marcador `data-mnemo-explanation`.
Não há um novo campo no tipo de nota nem outra base para explicações. Textos e
quebras de linha são preservados; HTML digitado é tratado como texto, sem execução.
Exportação, importação e backups preservam esse bloco. Notas antigas continuam
funcionando sem explicação.

Na API JSON e multipart, use `explanation`; `note.content.explanation` devolve o
texto separado. Em uma edição, omitir o campo preserva a explicação e enviar
`""` a remove. Evite remover o marcador HTML no editor do Anki para manter essa
separação no Mnemo.

A conclusão da sessão mostra frases distintas revisadas, tempo decorrido,
tempo médio por frase e percentuais de acerto. **Acerto em frases novas** considera
apenas a primeira resposta a cartões novos; **Acerto total** inclui todas as
avaliações da sessão. Difícil, Bom e Fácil contam como acerto; Errei, como falha.
São resultados observados nesta sessão, não uma estimativa de retenção futura.
Desfazer uma avaliação também a remove do resumo. O modo foco permanece ativo
na conclusão até voltar à home ou desligá-lo.

## Estatísticas do Anki

A página **Estatísticas** (`/estatisticas`) mostra os dados de gráficos retornados
pelo backend oficial do Anki, sem consultar outro banco nem alterar o agendamento.
Há filtros por perfil, baralho (incluindo sub-baralhos) e períodos de 30, 90 e
365 dias ou todo o histórico. A home continua dedicada à revisão.

Inclui resumo de hoje, calendário anual de atividade, histórico de revisões,
previsão dos próximos 30 dias,
distribuição dos cartões (incluindo suspensos/enterrados), avaliações, retenção,
intervalos, cartões adicionados e horários de estudo. Coleções SM-2 mostram
facilidade; coleções FSRS também mostram as estimativas nativas de memória.
O calendário usa todo o histórico do perfil/baralho, independentemente do filtro
de período dos demais gráficos, com navegação entre anos. A intensidade de cada
quadrado indica o número de revisões do dia; toque, passe o mouse ou use as setas
do teclado para consultar os valores. As datas seguem a virada do dia do Anki
no servidor.
Os gráficos oferecem os valores em **Ver dados**. Sem histórico, os percentuais
ficam como `—`, em vez de sugerirem uma retenção de zero.

`GET /v1/learners/{learner}/statistics?days=30&deck_id=...` devolve `engine`, `days`, `calendar`
e `graphs`, com os campos nativos serializados do protobuf do Anki. Contadores de
hoje e de retenção seguem a virada do dia do Anki no fuso do servidor. A previsão
mostra cartões já agendados, não uma promessa da fila futura nem novos cartões
que você ainda vai cadastrar. Respostas manuais/importadas seguem os critérios
de inclusão do próprio Anki.

## Playlist de áudios

A playlist tem duas abas com filas independentes:

- **Cards**: áudios das notas Anki, com filtro por baralho e sub-baralhos.
- **Biblioteca de áudios**: arquivos enviados diretamente, sem criar notas nem
  cartões Anki. Use **Adicionar áudios** para enviar um ou vários arquivos,
  de até 100 MiB cada. O nome do arquivo vira o título; a descrição é opcional.

As abas compartilham o player, os atalhos, a paginação de dez faixas e a separação
por meta. A ordem, as remoções, as escutas e o tempo ouvido são independentes por
origem e perfil. Cada origem tem sua própria meta local no navegador. Trocar de
aba ou perfil interrompe o áudio anterior; nenhum arquivo da outra fila é
reproduzido automaticamente.

Na biblioteca, o menu **⋯** permite editar título e descrição, remover a faixa
apenas da playlist ou excluir o arquivo e seu progresso mediante confirmação.
Em **Editar detalhes**, o campo opcional **Transcrição** permite colar ou escrever
o texto do áudio. Quando preenchido, **Mostrar transcrição** aparece abaixo do
player; o botão oculta/mostra o texto sem interromper a reprodução. A transcrição
começa recolhida ao selecionar outro áudio. Na biblioteca, é texto manual,
sem geração automática nem sincronização por tempo.
Editar os detalhes preserva as escutas. Arquivos idênticos são detectados por
SHA-256 e não são adicionados duas vezes ao mesmo perfil. Há estados individuais
para envios em lote: arquivos já enviados não são reenviados ao tentar novamente.

### Card reverso opcional

Ao cadastrar uma frase, marque **Criar também o card reverso** para gerar
dois cards: **frase original → resposta** e **resposta → frase original**.
A opção vem desmarcada e também está disponível no cadastro pela transcrição,
inclusive quando o áudio é recortado da história.

O Anki cria os dois cards a partir da mesma nota, com IDs e agendamentos
independentes. Editar o texto atualiza os dois sentidos; excluir a frase remove
ambos e seus históricos. Suspender ou mover um card continua sendo uma ação
individual. A biblioteca identifica o card invertido com **Reverso**.
Frases anteriores mantêm apenas o card original.

O painel distingue **Frases únicas** (notas distintas) de **Total de cards**
(inclui original e reverso). Uma frase com reverso conta como uma frase e
dois cards. **Palavras únicas** considera apenas o texto original, sem duplicar
palavras por causa do reverso. As métricas respeitam o filtro de baralho;
as revisões pendentes continuam contando cards independentes.
A API do painel retorna `phrases`, `total_cards` e `unique_words`.

O card reverso mostra a resposta em texto na frente. O áudio da frase original
fica disponível somente após revelar o verso, evitando entregar a resposta.
O arquivo de áudio é compartilhado e não é gerado nem armazenado duas vezes.

Na API JSON, envie `reverse: true`; no multipart, envie `reverse=true`.
O padrão é `false`. A criação continua retornando o card original.
`note.reverse_enabled` informa se a nota tem reverso; `card.reverse` distingue
cada sentido nas filas e na biblioteca. `note.content` permanece no sentido
original: clientes devem inverter a apresentação quando `card.reverse=true`.

O tipo nativo `Mnemo Phrase` recebe o campo opcional `AddReverse` e o segundo
template `Reverse`. A migração mantém o campo vazio nas notas existentes,
preservando seus cards e agendamentos. Backups e exportações `.colpkg`
preservam os dois sentidos.

### Criar cards a partir da transcrição

**Editar card** abre o mesmo formulário de cadastro, preenchido com frase, tradução, explicação e áudio atual. Os marcadores carregam o início e fim salvos e permitem recortar novamente a história; também é possível anexar outro arquivo ou gerar uma nova voz. Salvar atualiza o card existente e seus dois sentidos, preservando o baralho e o histórico. Sem escolher outro áudio, o atual é mantido. Alterações concorrentes impedem o salvamento inteiro.

Ao selecionar uma frase já cadastrada, a ação mostra **Editar card**, com um aviso discreto. A edição usa o card existente e preserva seu histórico; a identificação considera o vínculo exato na transcrição ou uma frase igual já cadastrada no perfil.

Na biblioteca de áudios, abra a transcrição e selecione um trecho de até
2.000 caracteres. O botão **Criar card** abre o formulário existente com a
frente preenchida. No celular, a ação aparece no rodapé; a seleção e a cópia
nativas continuam disponíveis.

Preencha a tradução ou resposta, escolha o baralho e configure o áudio se
desejar. A história pausa ao abrir o formulário e permanece na mesma posição.
Salvar fecha o formulário e mostra **Card criado · Ver card**, sem sair da
história. O último baralho usado nesse fluxo é lembrado por perfil.
A validação de duplicatas é a mesma da criação normal.

Novos cards da transcrição abrem com **Usar trecho da história** marcado.
O player do formulário destaca a seleção entre dois marcadores arrastáveis de
início e fim. Arraste os marcadores no player, use as setas do teclado ou os
botões de ajuste de 0,1 segundo. Os horários ficam visíveis, sem campos de
digitação. Também é possível marcar a posição atual enquanto ouve.
Histórias longas abrem com a seleção ampliada; **Ver áudio inteiro** alterna
para a linha do tempo completa.
**Ouvir trecho** reproduz apenas o intervalo selecionado. O início é preenchido
com o fim do recorte do card anterior na ordem do texto, ou zero quando não há
card anterior com recorte nesta versão da transcrição. O fim começa cinco
segundos depois, limitado à duração. A edição mantém os tempos já salvos.
O intervalo só é confirmado quando você salva o card.

O servidor recorta e converte o trecho para MP3, anexando-o à mídia do Anki.
O áudio original permanece intacto, e o card conserva seu áudio mesmo após
a exclusão da história. O trecho substitui a voz automática e o arquivo
anexado naquele card. Desmarque a opção para usar voz automática ou um arquivo.
O recorte exige FFmpeg/FFprobe, incluídos na imagem Docker; em execução nativa,
instale o pacote `ffmpeg`. Falhas e intervalos inválidos preservam o formulário
e não criam um card incompleto. O limite de áudio do card continua em 10 MB.

O toggle **Mostrar trechos com card**, desligado por padrão, destaca os trechos
que já geraram cards com um fundo verde suave, sem sublinhado.
Quando o card usa um recorte da história, toque no trecho para
iniciar a reprodução naquele ponto no player principal. Também é possível selecionar
o texto e usar **Ouvir trecho**. A história continua após a frase e, ao terminar,
a playlist segue suas configurações normais de avanço e repetição.

Durante a reprodução, mesmo com o toggle desligado, os trechos com tempos salvos ganham um fundo verde suave
ao chegar ao intervalo correspondente. O destaque acompanha reprodução normal,
recorte e mudanças de posição, e sai ao pausar ou deixar o intervalo.
O sublinhado de card permanece. Partes sem tempos cadastrados não recebem
sincronização automática.

O vínculo guarda posições em caracteres Unicode, texto exato e versão SHA-256
da transcrição em `source.anchor`, além dos tempos em segundos em
`source.clip`. A referência não depende do texto editável da frente do card:
frases repetidas são marcadas somente na ocorrência selecionada. Original e
reverso compartilham a mesma referência. Excluir o card remove a marcação.
Se a transcrição mudar, as referências antigas continuam no card, mas não são
aplicadas automaticamente à nova versão para evitar marcar outra ocorrência.

Cards anteriores a esse recurso não tinham posições e tempos registrados;
o sistema não tenta adivinhá-los. Cards novos sem recorte são marcados, mas
não oferecem reprodução de um intervalo da história.

Na API de criação, `source_anchor` é opcional, com
`{"start": 0, "end": 5, "text": "Hello", "version": "..."}`;
no multipart, envie-o como texto JSON. Os índices são intervalos com fim
exclusivo em pontos de código Unicode, não em unidades UTF-16. A versão está em
`transcript_version` no áudio. Referências desatualizadas retornam 409 antes
de criar o card. `GET /audio-library/{id}/annotations` retorna as referências
válidas no perfil atual.

O card guarda `source.audio_id` e `source.title` em metadados locais,
separados do conteúdo do Anki. A origem aparece na biblioteca de cards,
na edição e após revelar a resposta na revisão, com link para a história.
O backup completo preserva o vínculo; a exportação Anki `.colpkg` não inclui
esse metadado. Excluir a história preserva o card e o título de origem.

Na API de criação JSON ou multipart, `source_audio_id` é opcional e deve
identificar uma história existente no mesmo perfil.
Para recortar, envie também `source_clip: {"start": 1.2, "end": 3.4}`
(em segundos; no multipart, como texto JSON), sem `speech` nem áudio anexado.

### Armazenamento da biblioteca

Os **binários ficam no sistema de arquivos, não no SQLite**:
`MNEMO_DATA_DIR/<hash-do-perfil>/audio-library/<id>.<extensão>`. O banco lateral
`mnemo.sqlite3` contém apenas títulos, descrições, caminhos/identificadores,
hashes, duração e progresso. Os arquivos não vão para a pasta de mídia do Anki.
O upload é transmitido para um arquivo temporário e instalado na pasta persistente
antes da confirmação; a entrega de áudio usa streaming e aceita requisições Range.

No Docker, `MNEMO_DATA_DIR=/data` já está coberto por volume:

- Desenvolvimento: volume nomeado `data:/data` em `compose.dev.yaml`.
- Produção: bind mount `/dataPool/docker/data/mnemo/data:/data` no Mordor.

Portanto, recriar/atualizar o container preserva os arquivos, sem precisar de um
volume adicional. O backup completo do Mnemo inclui a biblioteca e seu progresso.
A exportação `.colpkg` continua sendo apenas do Anki; importar uma coleção
preserva os arquivos e os dados da biblioteca independente já existente.

### Imagens no Visual Library

Configure no backend (reinicie após alterar):

```dotenv
VISUAL_LIBRARY_ENABLED=true
VISUAL_LIBRARY_BASE_URL=http://visuallibrary:3000
VISUAL_LIBRARY_TOKEN=TOKEN_DA_APLICACAO_MNEMO
```

Cadastre um token de aplicação no Visual Library. A chave fica somente no backend,
enviada como Bearer em uploads e leituras; não deve ser colocada no frontend.
O contrato é `POST /api/assets`, com `image`, `source=mnemo`,
`hiddenFromGallery=false`, tags `mnemo` e `história` e referência `audio_story` com perfil/ID da história.
O Mnemo guarda o ID remoto; os bytes novos ficam no Visual Library.
Áudios, transcrições e descrições continuam no Mnemo.

A flag controla novos uploads. Desligá-la preserva a leitura das referências
existentes, desde que host e token permaneçam configurados. Imagens locais
anteriores continuam locais; não há migração automática. Remover uma história
não exclui o asset central, que pode estar sendo usado em outro lugar.
Falhas remotas retornam 503 sem criar a história; o formulário permite tentar
novamente. Uploads usam deduplicação por conteúdo do Visual Library.
A leitura autenticada passa por `GET /v1/learners/{learner}/audio-library/{id}/image`;
uma imagem indisponível permite recarregar sem interromper o áudio.

No Mordor, o serviço é `visuallibrary:3000` na rede externa `fables`.
O container Mnemo precisa estar nessa mesma rede (o compose atual do Mordor já está).
Em produção, o Ansible gera `mnemo.env`: configure
`mnemo_visual_library_enabled: true` em `vars/main_vars.yml` e
`MNEMO_VISUAL_LIBRARY_TOKEN` em `docker_secrets` no Vault do Mordor.
A chave `MNEMO_API_KEY` também deve estar no Vault, preservando a atual.
O deploy principal copia o compose versionado, gera o ambiente e reconcilia a stack. No Compose de desenvolvimento,
as variáveis já são repassadas; para usar a instância do Mordor em uma instalação
Docker local que também tenha essa rede, use um override:

```yaml
services:
  mnemo:
    networks: [default, fables]
networks:
  fables:
    external: true
```

O backup Mnemo guarda as referências remotas. Inclua também dados e banco do
Visual Library no plano de backup para preservar os originais.

### API da biblioteca

Os endpoints de biblioteca são autenticados e isolados por perfil:

- `GET /v1/learners/{learner}/audio-library?goal=10&limit=10`: consulta a fila.
- `POST /v1/learners/{learner}/audio-library/query`: próxima página com `goal`,
  `limit` e `exclude_audio_ids`.
- `POST /v1/learners/{learner}/audio-library/upload`: multipart com `audio`,
  `title`, `description`, `transcript` e `image` opcionais, limite de 100 MiB por áudio.
  A imagem é uma data URL PNG/JPEG/WebP de até 5 MiB.
- `PATCH /v1/learners/{learner}/audio-library`: organiza a fila com `action`,
  `audio_id` e `before_audio_id`/`after_audio_id` quando aplicável.
- `PATCH /v1/learners/{learner}/audio-library/{id}`: altera título, descrição e
  `transcript` opcional. Omitir `transcript` preserva o texto; `""` o remove.
- `DELETE /v1/learners/{learner}/audio-library/{id}`: exclui com `confirm=true`.
- `GET /v1/learners/{learner}/audio-library/{id}/audio`: entrega o arquivo.
- `POST /v1/learners/{learner}/audio-library/{id}/progress`: registra escuta com
  versão e `event_id`, usando a mesma semântica de repetição segura da fila de cards.

### Fila dos cards

A página **Playlist** (`/playlist`) reúne os cards com áudio do perfil e baralho
selecionados, incluindo sub-baralhos. Cada nota aparece uma única vez. Arquivos
que não existem mais na coleção não entram na lista.

O player oferece reprodução contínua, anterior/próximo, avanço e retorno de cinco
segundos, busca pela barra, volume, modo aleatório e repetição de faixa ou da lista.
Na playlist, `Espaço` reproduz/pausa; `←` e `→` voltam/avançam cinco segundos;
`Shift` + `←`/`→` muda para a faixa anterior/próxima, entre as faixas carregadas.
Os atalhos aparecem nos controles, sem legenda adicional, e não interferem em
campos de edição, sliders, diálogos ou na reordenação das faixas.
Acima do player, **Meta por áudio** e **Pausa entre áudios** reúnem as preferências de escuta.
Na aba Cards, **Mostrar transcrição** exibe a frase e a tradução do próprio card,
sem interromper a reprodução. O texto começa oculto ao trocar de faixa.

**Pausa entre áudios** oferece sem pausa, 2, 5 ou 10 segundos, com uma preferência
local independente em cada aba. Ao terminar uma faixa, uma contagem regressiva
dá tempo para repetir em voz alta antes da próxima faixa ou repetição. Esse tempo
não conta como escuta. Pausar interrompe a espera; reproduzir novamente continua
com a próxima faixa. Trocar de aba/perfil ou escolher manualmente outra faixa
cancela a espera. O intervalo não carrega mais faixas nem altera o limite da fila.
A lista permite arrastar as faixas pela alça, com mouse ou toque, e removê-las
apenas da playlist. No teclado, selecione a alça, pressione Espaço, use as setas
e confirme com Espaço; Escape cancela. A ordem é salva sem interromper o áudio; **Restaurar
removidas** recupera as faixas do baralho selecionado. Nenhuma dessas ações exclui
cards nem registra avaliações no Anki.

Ordem, remoções, posição e escutas ficam salvas no servidor por perfil, separadas
do histórico de revisões. Ao atualizar a página, o player seleciona a primeira faixa do topo, na
posição zero. É preciso iniciar a reprodução manualmente. O progresso é sincronizado durante a reprodução e ao pausar; falhas de
conexão deixam eventos pendentes no navegador para uma nova tentativa, sem contar
uma escuta duas vezes. Pular a barra não soma o trecho pulado ao tempo ouvido nem
conclui uma escuta. A meta é um número inteiro positivo editável, salvo como preferência local. Ao atingir a
meta, a faixa passa automaticamente para **Concluídos**, abaixo de **Em
andamento**. Aumentar a meta traz de volta as faixas abaixo do novo valor;
diminuí-la reclassifica as que já atingiram esse valor. O histórico de escutas é
preservado, e as faixas podem ser reordenadas dentro de cada grupo.
As faixas concluídas usam fundo verde suave, indicador de conclusão e total de
escutas. **Escutar áudios concluídos** reproduz somente as concluídas carregadas,
respeitando pausa, aleatório e repetição. A fila normal reproduz somente **Em andamento**,
inclusive ao repetir ou usar aleatório; atingir a meta retira a faixa da repetição.
Quando não há mais faixas em andamento carregadas, o player para. Concluídos só
entram na reprodução por uma escolha explícita da faixa ou do botão da seção.
**Ouvir do início** reinicia a faixa sem
apagar as escutas; a meta pode ser aumentada para voltar a faixa a Em andamento.

A duração é extraída dos arquivos no servidor e armazenada em cache. Quando o
formato não fornece duração reconhecível, a página informa quantas faixas ainda
não têm esse dado e o completa após a reprodução no navegador. Trocar o arquivo
de áudio reinicia o progresso daquela faixa, preservando as revisões do card.
A lista mostra dez faixas por vez; **Carregar mais** exibe até dez adicionais.
A prioridade de **Em andamento** é calculada sobre a playlist inteira antes de
buscar cada página. As concluídas vêm depois, preservando a ordem manual dentro
de cada grupo. A continuação exclui as faixas já carregadas, evitando pular ou
repetir itens quando uma faixa atinge a meta durante a reprodução. Alterar a meta
refaz a primeira página com a nova classificação, sem interromper o áudio.
Os arquivos são baixados somente ao escolher uma faixa.
A reprodução para no fim das faixas carregadas. Apenas **Carregar mais** inclui
o próximo lote. O modo aleatório também fica restrito a essas faixas e toca cada
uma uma vez; a repetição, quando ativada, repete somente as faixas carregadas.

Controles de mídia do sistema são integrados quando o navegador oferece suporte.
A reprodução com a tela bloqueada depende do navegador e do aparelho; a playlist
não disponibiliza os áudios offline.

A API autenticada oferece:

- `GET /v1/learners/{learner}/playlist?deck_id=...&offset=0&limit=50`:
  faixas, duração, tempo ouvido e próxima página (`limit` de 1 a 100).
- `GET /v1/learners/{learner}/playlist?goal=10`: prioriza as faixas abaixo da meta
  antes da paginação. Sem `goal`, mantém a ordem manual da API.
- `POST /v1/learners/{learner}/playlist/query`: consulta a próxima página com
  `goal`, `limit`, `deck_id` opcional e `exclude_note_ids` das faixas já carregadas;
  a consulta não altera o progresso.
- `PATCH /v1/learners/{learner}/playlist`: ações `move`, `up`, `down`, `remove` e
  `restore`, com `note_id` e `deck_id` quando aplicáveis. `move` recebe `before_note_id` ou
  `after_note_id` para indicar o destino.
- `POST /v1/learners/{learner}/playlist/{note_id}/progress`: posição, tempo ouvido,
  término e versão do áudio, com `event_id` único para repetir a mesma requisição
  com segurança. Reutilizar o identificador com outro conteúdo retorna conflito.

## Instalar como aplicativo (PWA)

O Mnemo pode ser instalado pelo menu do navegador e abre em uma janela própria.
Na produção, acesse **https://srs.marcal.dev**; no ambiente de teste, use
`http://127.0.0.1:3000`. A instalação requer HTTPS ou localhost.
No Chrome/Edge, use a opção **Instalar aplicativo** do navegador; no iPhone/iPad,
use **Compartilhar → Adicionar à Tela de Início** no Safari.

As revisões, frases e áudios continuam dependendo do servidor. Sem conexão, o
aplicativo mostra uma tela para tentar novamente. O service worker guarda somente
essa página e seus recursos visuais; não armazena respostas da API, coleções,
áudios ou avaliações e não envia avaliações em segundo plano. Atualizações são
consultadas pela rede, e um novo service worker assume após fechar as janelas
que ainda usam a versão anterior. Os ícones derivam do favicon existente.

## Docker

O `Dockerfile` tem dois alvos: `runtime` (padrão, binário release sem compiladores)
e `development` (binário debug, fontes e ferramentas Rust/Python). Ambos usam
Python/uv/Rust nas versões do mise e executam o serviço como usuário `mnemo`,
UID 10001. `.env`, dados locais e caches do host não entram no contexto de build.
A imagem tem healthcheck em `/ready`, consultando o backend Anki real.

### Desenvolvimento com Compose

Requer Docker com BuildKit e Compose com suporte a Watch e `sync+restart`.
O arquivo é `compose.dev.yaml`. Use a chave já configurada no `.env`:

```sh
mise run docker:dev
# Equivalente:
docker compose -f compose.dev.yaml up --build --watch
```

Abra **http://127.0.0.1:3000**. Se o servidor nativo já estiver nessa porta,
pare-o ou configure `MNEMO_HTTP_PORT=3001` no `.env` e abra a porta 3001.
A porta do container continua sendo 3000. O fuso padrão do Compose é
`America/Sao_Paulo`, configurável com `TZ` no `.env`, para a virada de dia do Anki.

Rust, interface incorporada e manifests de dependências acionam rebuild com
cache de compilação; Python é sincronizado e o serviço reinicia. Após a recarga,
atualize a aba do navegador. O modo Watch segue a
[documentação do Compose](https://docs.docker.com/compose/how-tos/file-watch/).

O volume `mnemo-dev_data` guarda as coleções e mídia, separado de `./data/`.
O volume `mnemo-dev_backups` guarda as cópias completas em `/backups`.
Os volumes de Cargo aceleram testes executados dentro do container. Para executar
os testes Rust/Python nesse ambiente:

```sh
docker compose -f compose.dev.yaml exec mnemo cargo test --locked
docker compose -f compose.dev.yaml exec mnemo python -m unittest discover -s backend -p 'test_*.py' -v
mise run docker:logs
mise run docker:down
```

`down` preserva os volumes. `down --volumes` apaga os dados de desenvolvimento.
Mudanças nas variáveis do `.env` precisam de um novo `up` para recriar o container.

Dentro de Docker, conexões publicadas passam pela ponte de rede e não chegam
como loopback. O Compose define `MNEMO_WEB_ALLOW_NON_LOOPBACK=true` e publica a
porta **apenas em 127.0.0.1**. As verificações de Host local, Origin, Fetch Metadata
e `X-Mnemo-Client` continuam ativas. Fora desse modo, conexões web não loopback
continuam rejeitadas. A API `/v1` sempre exige a chave Bearer.

### Imagem final

```sh
mise run docker:build
mise exec -- docker run --rm --init \
  --env MNEMO_API_KEY \
  --env MNEMO_WEB_ALLOW_NON_LOOPBACK=true \
  --env TZ=America/Sao_Paulo \
  --publish 127.0.0.1:3000:3000 \
  --mount type=volume,source=mnemo-data,target=/data \
  --mount type=volume,source=mnemo-backups,target=/backups \
  mnemo:local
```

O mise fornece a chave do `.env` ao comando; apenas `MNEMO_API_KEY` é repassada.
Os caminhos dentro da imagem são `/app/backend`, `/app/.venv/bin/python` e `/data`.
Não monte o diretório de dados em dois processos simultâneos.

### Publicação no GHCR com Make

O fluxo segue o `media-pulse`. A imagem padrão é
`ghcr.io/vitormarcal/mnemo`, usando o alvo final `runtime` do Dockerfile.
Autentique o Docker no GHCR com uma credencial com permissão de publicação:

```sh
docker login ghcr.io

# Teste: publica somente a tag informada, sem alterar latest.
make dev VERSION=0.2.0-beta.1

# Release: publica a versão e também latest.
make release VERSION=0.2.0
```

`make release` rejeita `dev`, `latest` e versões de pré-release
`alpha`, `beta`, `rc` ou `snapshot`. Validação, build e push são sequenciais,
inclusive com `make -j`; falhas interrompem os próximos passos.

Também é possível compilar e publicar separadamente:

```sh
make build VERSION=0.2.0
make push VERSION=0.2.0

# Tags adicionais para os comandos individuais:
make build VERSION=0.2.0 EXTRA_TAGS="latest"
make push VERSION=0.2.0 EXTRA_TAGS="latest"
```

`VERSION` usa `dev` por padrão. As variáveis `IMAGE_NAME`, `DOCKERFILE` e
`CONTEXT` permitem alterar o destino e os caminhos. `make help` lista os comandos.
A publicação envia a imagem da plataforma local; não cria uma imagem multiplataforma.
Para executar a imagem publicada, use `ghcr.io/vitormarcal/mnemo:0.2.0` no lugar
de `mnemo:local` no comando de execução acima, com a mesma chave e volumes.

## Dados

Cada perfil tem uma coleção independente, fora da pasta do Anki Desktop:

```text
data/
  .lock
  <sha256 do identificador do aluno>/
    collection.anki2
    collection.media/
    collection.media.db2
    mnemo.sqlite3
    profile.json
```

O Anki gerencia coleção e mídia. `mnemo.sqlite3` guarda tokens de preview,
idempotência de transporte e a preferência de voz/velocidade por baralho. Não há outra cópia do agendamento. O hash evita
interpretar identificadores de alunos como caminhos.

O worker acessa as coleções sequencialmente no mesmo thread, mantendo até oito
abertas. Um lock impede dois processos Mnemo de usar o mesmo diretório.
Use a exportação `.colpkg` para trocar dados com o Anki Desktop. Se optar por
abrir diretamente os arquivos internos, pare o Mnemo antes; nunca abra a mesma
coleção nos dois programas ao mesmo tempo.

### Backups e restauração

Em **Dados e backups**, crie, baixe e restaure backups. O serviço verifica a cada
minuto se a última cópia tem mais de 6 horas, mantendo as 30 mais recentes.
O backup fecha as coleções e inclui todos os perfis, mídia e metadados de transporte,
com um manifesto de checksums SHA-256. O cache de síntese é descartável e não é incluído.
Falhas de backup são registradas nos logs. Copie ou baixe arquivos para outro local:
um volume no mesmo computador não protege contra perda do disco.

Fora do Docker, o destino padrão é `data/backups`; configure `MNEMO_BACKUP_DIR`
para outro caminho. No Compose, o destino é o volume separado `mnemo-dev_backups`.
Restaurar substitui **todos os perfis** e exige `confirm: true`. O arquivo é
validado antes da substituição, e uma cópia dos dados atuais é criada antes.
A troca usa um journal: após interrupção, a inicialização recupera a coleção
anterior se a substituição não tiver sido concluída. Tokens de preview são descartados.

Endpoints globais, sem o prefixo `/learners/{learner}`:

- `GET /v1/backups`: listar cópias (`id`, `created_at`, `size`).
- `POST /v1/backups`: criar uma cópia consistente.
- `GET /v1/backups/{id}`: baixar o arquivo `.tar.gz`.
- `POST /v1/backups/{id}/restore`: restaurar com `{"confirm":true}`;
  retorna também `safety_backup`, identificador da cópia anterior à restauração.

As cópias continuam disponíveis após restaurar. Não é preciso parar o serviço
para usar esses endpoints; o ator serializa o acesso às coleções.

O perfil inicial é `pessoal`. Perfis separam dados e não são contas com senha.
Os baralhos ficam sob uma raiz `Mnemo`, oculta na interface, para permitir estudar
todos juntos. Existe um baralho inicial `Geral`; todo cartão pertence a um
baralho Anki. Não é implementada sincronização com AnkiWeb.

IDs da API são IDs nativos Anki representados como **strings**, sempre usados
no contexto do aluno, preservando precisão em JavaScript.

## API

Todos os endpoints `/v1` exigem `Authorization: Bearer <MNEMO_API_KEY>`.
A chave acessa a instalação inteira e deve ficar no servidor consumidor.
A interface usa `/web-api`, restrita por padrão a loopback, host local e mesma
origem. O modo Docker descrito acima permite a conexão pela ponte de rede.
A chave nunca é enviada ao navegador.

- `/openapi.json`: contrato gerado dos tipos e handlers.
- `/health`: disponibilidade do processo HTTP.
- `/ready`: consulta ao backend Anki real.
- Erros: `{"error":{"code":"...","message":"..."}}`.
- Toda resposta inclui `x-request-id`.

| Método | Caminho após `/v1` | Função |
| --- | --- | --- |
| GET | `/engine` | Versão Anki efetivamente carregada |
| GET | `/speech/voices` | Catálogo de vozes disponíveis |
| POST | `/speech/preview` | Gerar ou reutilizar prévia MP3 |
| GET | `/learners/{learner}/dashboard` | Estatísticas, contagens nativas e baralhos |
| GET / POST | `/learners/{learner}/decks` | Listar / criar baralhos |
| PATCH | `/learners/{learner}/decks/{id}/speech` | Salvar voz e velocidade padrão |
| GET / POST | `/learners/{learner}/phrases` | Listar página / criar nota e cartão Anki |
| POST | `/learners/{learner}/phrases/check` | Verificar o primeiro campo sem cadastrar |
| POST | `/learners/{learner}/phrases/upload` | Criar frase com áudio via multipart |
| GET | `/learners/{learner}/queue` | Fila e contagens do Anki |
| POST | `/learners/{learner}/examples` | Cadastrar as frases de exemplo |
| GET | `/learners/{learner}/cards/{id}` | Estado e versão do cartão |
| POST | `/learners/{learner}/cards/{id}/preview` | Previsão nativa e token |
| POST / GET | `/learners/{learner}/cards/{id}/reviews` | Responder / consultar revlog |
| PATCH | `/learners/{learner}/cards/{id}/deck` | Mover cartão preservando progresso |
| GET | `/learners/{learner}/notes/{id}` | Texto e referência de áudio |
| GET | `/learners/{learner}/notes/{id}/audio` | Baixar mídia com autenticação |
| POST | `/learners/{learner}/notes/{id}/audio` | Gerar novamente o áudio da nota |

Dashboard, fila e preview aceitam `?deck_id=ID`. Sem filtro, usam a raiz. A fila
aceita `limit` entre 1 e 100, padrão 100. A seleção respeita limites diários
nativos: nem todas as frases da coleção precisam estar elegíveis no dia.
A interface consulta novamente a fila depois de cada resposta e mostra os totais
nativos de `counts`, que podem ser maiores que o lote de `items`.

O dashboard retorna apenas estatísticas e baralhos, sem `items`. A biblioteca
usa `GET /phrases?limit=50&deck_id=ID`, com `items` e `next_cursor` na resposta.
Para continuar, envie `before=<next_cursor>`; o limite máximo é 100. A ordem é
por ID de cartão decrescente. Inserções novas não deslocam as páginas em curso;
mover cartões entre baralhos pode mudar a composição das páginas seguintes.
A atualização automática de 30 segundos consulta somente as estatísticas.

Duplicidade, IDs externos e palavras usam índices descartáveis em memória,
reconstruídos das notas Anki quando necessários. Criações atualizam o índice;
mudanças de baralho invalidam as estatísticas. Ao reabrir uma coleção, inclusive
após edição offline no Anki Desktop, os índices são reconstruídos.

### Criar e responder

Criação: envie `question`, `answer`, e opcionalmente `deck_id`, `external_id` e
`speech: {"voice":"en-US-AvaNeural","rate":0}`. Sem `speech`, clientes da API
continuam cadastrando sem geração automática.
A interface consulta a duplicidade enquanto você digita o primeiro campo,
após 350 ms sem alterações, e destaca o campo quando encontra uma frase igual.
Para fazer a mesma consulta pela API, envie apenas `{"question":"..."}` a
`phrases/check`: o resultado contém `exists` e, havendo repetição, os IDs da nota,
do cartão e o nome do baralho, quando localizados pela busca nativa.
Esses metadados podem ser nulos (por exemplo, com quebras de linha), sem impedir
o aviso e o bloqueio de duplicidade. A consulta não cadastra nem reserva uma frase;
a criação mantém a validação final para proteger requisições concorrentes.
Frases repetidas no mesmo perfil, inclusive em baralhos diferentes, são
rejeitadas com HTTP 409 e código `duplicate_phrase`.
A comparação usa `Note.fields_check()` do backend oficial do Anki,
assim como seu editor, para o primeiro campo do mesmo tipo de nota. Maiúsculas e
espaços internos diferentes podem formar frases distintas. O Mnemo remove espaços
nas extremidades antes da consulta e do cadastro. Edição e importação usam o mesmo
validador nativo. A verificação ocorre antes de gravar nota ou áudio.
A resposta contém `note` e `card`. Obtenha o preview de um cartão elegível e use
seu token na resposta:

```http
POST /v1/learners/pessoal/cards/<ID>/reviews
Authorization: Bearer <chave>
Content-Type: application/json
Idempotency-Key: <UUID da operação>

{
  "rating": "again",
  "expected_version": 0,
  "review_token": "<token do preview>"
}
```

`rating`: `again`, `hard`, `good`, `easy`. A versão é o número de respostas
registradas pelo Anki. `card.memory_state` contém `stability` (dias) e
`difficulty` (1–10) quando o cartão usa FSRS; no agendador clássico, retorna
`null`. `card.desired_retention` é a retenção nativa quando disponível, também
podendo ser `null`.
O token expira em 15 minutos e pertence ao cartão e versão
de origem. Reenvie exatamente o mesmo corpo e chave se uma resposta se perder:
a resposta original é devolvida sem contar outra revisão. Chaves são únicas por
aluno. Reutilização indevida, versão antiga ou token inválido retornam 409.
Os registros de avaliações e operações de desfazer concluídas são mantidos por
sete dias a partir da conclusão. A limpeza ocorre ao abrir o perfil e, durante
seu uso, no máximo uma vez por hora. Operações pendentes de recuperação e a
avaliação ainda disponível para desfazer são preservadas. Após a retenção, a
resposta original de uma requisição antiga deixa de estar disponível; use uma
nova chave e um novo preview para uma nova avaliação. Essa limpeza não remove o
histórico de estudos do Anki nem as preferências de voz. Na atualização de bases
antigas, os registros concluídos recebem sete dias de retenção desde a migração.


A intenção é persistida antes de chamar `answer_card()`. Se o worker reiniciar
após o commit do Anki e antes de salvar a resposta, recupera o resultado pelo
revlog nativo. Intenções sem commit são descartadas antes de novas operações.
O ator Rust termina de consumir a resposta mesmo quando o cliente desconecta.

Histórico: `?after=ID_DO_REVLOG&limit=50`, com `next_cursor`. Os campos `interval`
e `previous_interval` seguem o revlog Anki: positivos em dias e negativos em
segundos. `factor` é o valor bruto do revlog Anki; não é o estado de dificuldade
do cartão. O histórico mantém o formato nativo do Anki. Revisões manuais podem ter
`rating="manual"`.

### Editar, excluir e suspender

Na biblioteca, **Editar** altera frase e tradução preservando o cartão e seu
histórico. Alterar o texto original remove a referência ao áudio anterior;
gere outro pelo botão da biblioteca. O arquivo anterior fica na mídia do Anki.
**Excluir frase** remove nota, cartão e histórico, após criar um backup completo.
**Suspender** retira o cartão da fila; **Retomar** devolve a elegibilidade ao Anki.

- `PATCH /notes/{id}`: `question`, `answer`, `expected_revision`.
- `DELETE /notes/{id}`: `expected_revision`, `confirm: true`.
- `PATCH /cards/{id}/suspension`: `{"suspended":true}` ou `false`.

`note.revision` é uma revisão opaca do conteúdo. Reenvie-a para impedir que uma
edição antiga sobrescreva outra sessão; conflitos retornam `409 note_changed`.
A validação de duplicidade continua valendo para edições.

### Excluir baralho

Selecione um baralho e clique em **Excluir baralho**. A confirmação informa que
seus sub-baralhos, frases, cartões e acesso ao histórico também serão removidos.
Um backup completo é criado antes; se o backup falhar, a exclusão não ocorre.
A remoção usa a operação nativa do Anki. O baralho **Geral** e a raiz **Mnemo**
são permanentes. Outros baralhos e perfis são preservados.

`DELETE /decks/{id}` exige `{"confirm":true}`. A resposta informa
`deleted_deck_ids`, `deleted_cards` e `safety_backup`. `Deck.can_delete` informa
se a interface deve habilitar a ação. Após excluir, a interface seleciona todos
os baralhos e limpa a seleção persistida. Para recuperar, restaure o backup em
**Dados e backups**; a restauração substitui todos os perfis pelo snapshot.

### Desfazer a última avaliação

A fila retorna `undo: {review_id, card_id}` quando o último passo nativo é uma
avaliação desfazível, ou `null`. A interface oferece **Desfazer avaliação** durante
a revisão e na conclusão. A operação usa `Collection.undo()`; restaura estado
de agendamento, revlog e contadores diários do Anki, sem fórmulas próprias.

```http
POST /v1/learners/pessoal/reviews/undo
Authorization: Bearer <chave>
Idempotency-Key: <UUID da operação>
Content-Type: application/json

{"review_id":"<ID da última avaliação>"}
```

Repita a mesma chave/corpo se a resposta se perder. A intenção de desfazer é
persistida e recuperada após falha entre o commit nativo e a resposta. A chave da
avaliação desfeita passa a retornar `409 review_undone`; tokens antigos são
invalidados, inclusive quando `card.version` volta ao número anterior.

Há um nível de desfazer. Outra alteração na coleção ou seu fechamento
(reinício, backup, exportação ou troca após oito perfis abertos) encerra essa
possibilidade. O backend retorna `409 undo_unavailable` quando ela expirou.

### Troca com Anki Desktop

Em **Dados e backups**, exporte o perfil para `.colpkg`. A exportação oficial
inclui os baralhos, configurações de agendamento, histórico, IDs e áudio. Importe esse arquivo num perfil
separado do Anki Desktop: importar `.colpkg` substitui a coleção desse perfil.
Para voltar, exporte a **coleção completa**, incluindo mídia, pelo Anki.

- `GET /collection`: baixar o pacote nativo do perfil.
- `POST /collection`: multipart com `package` e `confirm=true`, até 100 MiB.

O Mnemo valida o pacote em uma pasta temporária, cria um backup completo e então
substitui somente o perfil de destino. Outros perfis são preservados.
Preferências de voz locais são mantidas para baralhos cujos IDs continuem iguais;
tokens e caches de idempotência anteriores à importação são descartados.

O suporte é a coleções **originadas no Mnemo**, com tipo `Mnemo Phrase`
(um cartão por nota, ou dois quando o reverso está habilitado) e cartões sob o baralho `Mnemo`. Coleções genéricas,
baralhos renomeados fora dessa raiz ou frases duplicadas são rejeitados antes da
troca. Edições textuais com HTML do editor do Anki são convertidas para texto na
API. Não há merge entre coleções, `.apkg`, sincronização automática ou AnkiWeb.
A interoperabilidade é testada pela biblioteca oficial; não depende da GUI instalada.

### Áudio

Na área **Frases**, a ação **Trocar áudio** (ou **Gerar áudio**) permite escolher
entre **Gerar por voz** e **Enviar arquivo**. O envio aceita os mesmos formatos
do cadastro, até 10 MiB, com prévia antes de salvar. A substituição preserva
texto, baralho, agendamento e histórico; original e reverso compartilham o áudio.

A API de envio é `POST /notes/{id}/audio/upload`, multipart com `audio` e
`expected_revision` (a revisão retornada em `note.revision`). O sucesso retorna
a nota atualizada. Se a nota mudou desde a abertura do formulário, retorna 409,
sem substituir o arquivo anterior; arquivos inválidos também preservam o áudio.
As configurações de voz do baralho continuam sendo alteradas apenas no fluxo
**Voz do baralho**.


Ao mostrar o card original na revisão, a interface reproduz automaticamente seu áudio
salvo ou usa a voz do navegador quando disponível. O botão de áudio e o atalho
`R` permitem ouvir novamente. Ao trocar de cartão ou sair da revisão, a reprodução
anterior é interrompida. No card reverso, o áudio original só fica disponível
após revelar a resposta. Se o navegador bloquear a reprodução automática, use o
botão de áudio para iniciá-la.

O multipart aceita `question`, `answer`, `deck_id`, `external_id` e `audio`.
Áudio e baralho são opcionais. O limite é 10 MiB, em MP3, WAV, OGG, FLAC, WebM
ou M4A. A assinatura é verificada; a reprodução depende do codec do navegador.
O arquivo é gravado com `Collection.media.write_data()` e referenciado pelo
campo Audio da nota no formato nativo `[sound:...]`.

A interface oferece prévia do arquivo antes de salvar. O arquivo anexado tem
prioridade sobre `speech`. JSON comum tem limite de 256 KiB; o upload possui
limite separado para áudio.

### Vozes e geração automática

A interface gera o MP3 automaticamente ao salvar uma frase sem arquivo anexado.
É possível desligar essa opção e usar a voz do navegador como fallback.
Em **Voz do baralho**, escolha a voz e a velocidade padrão dos próximos áudios;
isso não altera os arquivos existentes. No cadastro é possível escolher outra
voz, ouvir uma prévia e ajustar a velocidade. **Trocar áudio** / **Gerar áudio**
na biblioteca abre o mesmo seletor para uma frase existente. Gerar novamente
atualiza apenas a mídia da nota, preservando cartão e histórico.

`GET /speech/voices` retorna `id`, `name`, `locale` e `gender`. O catálogo vem do
serviço Edge, sem lista fixa no frontend. `POST /speech/preview` aceita:

```json
{"text":"Hello!", "voice":"en-US-AvaNeural", "rate":-15}
```

A resposta é `audio/mpeg`. `rate` vai de -50 a 50 (percentual; 0 é normal).
O texto pode ter até 2000 caracteres. O padrão inicial do baralho é Ava em
inglês americano e velocidade normal. O nome da voz já determina o idioma.
Para salvar um padrão, envie `voice` e `rate` a `PATCH /decks/{id}/speech`;
para gerar novamente uma nota, use o mesmo corpo em `POST /notes/{id}/audio`.
No multipart, `speech` é uma string JSON; no endpoint JSON é um objeto.

A síntese ocorre em um subprocesso separado do ator Anki, com até duas chamadas
simultâneas, timeout e erros de serviço (`speech_unavailable`, `speech_busy`).
A frase é validada e verificada por duplicidade antes da geração e novamente
antes do commit. Se a geração falhar, nenhuma nota parcial é criada, e o
formulário conserva os dados para tentar novamente ou anexar um arquivo.
Ao gerar novamente, um conflito de edição retorna `409 audio_changed` e não
sobrescreve o áudio mais recente. O arquivo anterior fica disponível para a
verificação de mídia do Anki, que pode limpar os arquivos sem referência.

O cache de prévias fica em `data/speech-cache/`: catálogo por 24 horas (com
fallback ao catálogo salvo em caso de indisponibilidade) e MP3s por até 7 dias,
limitados a 256 arquivos / aproximadamente 64 MiB. A chave inclui texto, voz e
velocidade; ouvir a prévia e salvar reutiliza a mesma geração. Esse cache é
descartável. Áudios anexados à coleção ficam em `collection.media`, persistem no
volume Docker e funcionam offline, inclusive no Anki Desktop.

Apenas a geração inicial precisa de internet e envia o texto da frase ao serviço
Microsoft Edge. A integração é comunitária; pode exigir atualização se o serviço
mudar. Não requer chave de API nem instalar o navegador Edge. Consulte o
[projeto edge-tts](https://github.com/rany2/edge-tts).

## Estrutura

- `src/engine.rs`: processo worker e protocolo privado serializado.
- `src/speech.rs`: processos TTS fora do ator Anki, com limite de concorrência.
- `src/api.rs`: HTTP, uploads e validação de transporte.
- `src/web.rs`: interface e controle de acesso local.
- `backend/worker.py`: adaptação para as APIs oficiais do Anki.
- `backend/backups.py`: snapshots completos e restauração recuperável.
- `backend/transfers.py`: importação e exportação nativas `.colpkg`.
- `web/manage.js`: edição e manutenção de dados.
- `backend/scheduler.py`: preset do Anki Desktop aplicado pela API nativa.
- `backend/library.py`: paginação, consultas de leitura e índices derivados.
- `backend/speech.py`: provider Edge, cache de vozes e de MP3.
- `backend/test_worker.py`: testes com coleções e revlog nativos.
- `tests/api.rs`: integração HTTP Rust com o backend real.
- `web/`: interface sem framework ou build JavaScript.

Arquivos web são incorporados ao binário: alterações exigem recompilar Rust.
Alterações no adaptador Python exigem reiniciar o serviço.

Dependência: [anki no PyPI](https://pypi.org/project/anki/), licenciada sob
AGPL-3.0-or-later; [código-fonte oficial](https://github.com/ankitects/anki).
A licença do código próprio do Mnemo ainda não foi definida.

### Ordenação da playlist

Em **Ordenar faixas**, escolha ordem manual, mais novos, mais antigos, mais ouvidos, menos ouvidos ou nunca ouvidos. As ordens de escuta incluem somente áudios já iniciados e abaixo da meta; escutas parciais também contam como iniciadas. A quantidade de escutas define a ordem, com o tempo ouvido como desempate. Nunca ouvidos exclui qualquer escuta parcial. Mais novos/antigos usam a data de cadastro e mantêm Concluídos na seção própria.

A ordenação vale para toda a lista, incluindo páginas ainda não carregadas, tanto nos cards quanto na biblioteca. A preferência é salva por perfil e fonte, e a ordem manual fica preservada. Para arrastar e reorganizar, selecione **Ordem manual**.
