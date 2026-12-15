# Testar a Granitrans v0.3.3 em privado no Windows

Comece por **Simulação**. A autenticação pode ser verificada separadamente. A **Extração real** fica reservada para um teste autorizado, com uma única guia fictícia por abertura. Esta preparação não inclui uma extração real.

## Instalar uma vez

1. Tenha o Microsoft Edge, o Git para Windows e o Python 3.10 ou posterior instalados. Recomenda-se Python 3.12 ou 3.13 de 64 bits.
2. Extraia o ZIP e faça duplo clique em [Instalar Granitrans Teste.cmd](../tools/Instalar%20Granitrans%20Teste.cmd). Mantenha juntos os ficheiros da pasta `tools`, incluindo `private-preview-revision.txt`. A instalação precisa de acesso ao GitHub e ao índice de dependências Python.
3. Confirme que o SHA completo mostrado no terminal é o do ficheiro `private-preview-revision.txt`. Essa é a revisão que o lançador instala e volta a verificar ao abrir. A aplicação fica numa cópia Git isolada em `%LOCALAPPDATA%\GranitransV02Teste\app-<SHA>`. Cada revisão tem a sua pasta. O instalador reutiliza a cópia da mesma revisão quando a origem corresponde ao repositório Granitrans, o commit está destacado e a pasta está limpa.

Ao executar os ficheiros diretamente a partir de uma cópia local do repositório, a revisão é o commit atual dessa cópia. Guarde quaisquer alterações na pasta `tools` no Git antes de executar o instalador.

O instalador atua no seu computador. As configurações de GitHub Pages, Cloudflare Access e do Worker continuam a ser administradas pelo processo de publicação aprovado.

## Atualizar uma instalação existente

1. Feche a janela de teste, extraia o novo ZIP e faça duplo clique em [Atualizar Granitrans Teste.cmd](../tools/Atualizar%20Granitrans%20Teste.cmd), na pasta `tools` do novo pacote.
2. Compare o SHA apresentado com `private-preview-revision.txt`. Aguarde a mensagem de conclusão e faça duplo clique em **Abrir Granitrans Teste.cmd** nessa mesma pasta.

A atualização valida e reutiliza o ambiente Python que já foi instalado. O Git prepara apenas a cópia da revisão pedida, numa pasta própria. Pode voltar a abrir uma revisão anterior pelos ficheiros do pacote respetivo.

Se o ZIP não estiver disponível, pode obter os mesmos ficheiros diretamente do GitHub. Preencha `$sha` com o SHA completo indicado nesta entrega e execute o bloco em PowerShell. A pasta `lancador-<SHA>` contém os dois `.cmd` para voltar a abrir esta revisão.

```powershell
$sha = '<SHA completo desta entrega>'
$repo = 'https://github.com/mmarcelino80/granitrans-packing-lists.git'
$pasta = Join-Path $env:LOCALAPPDATA "GranitransV02Teste\lancador-$sha"
if ($sha -cnotmatch '^[0-9a-f]{40}$') { throw 'Indique o SHA completo.' }
if (-not (Test-Path -LiteralPath $pasta)) {
    git clone --no-checkout --no-tags --single-branch --branch codex/desktop-novo-packing-list $repo $pasta
    if ($LASTEXITCODE -ne 0) { throw 'Falhou a cópia do GitHub.' }
    git -C $pasta checkout --detach $sha
    if ($LASTEXITCODE -ne 0) { throw 'Falhou a seleção da revisão.' }
}
$head = git -C $pasta rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $head -cne $sha) { throw 'A revisão local não corresponde ao SHA pedido.' }
$origem = git -C $pasta config --local --get remote.origin.url
if ($LASTEXITCODE -ne 0 -or $origem -cne $repo) { throw 'A origem do lançador não corresponde ao repositório.' }
$estado = git -C $pasta status --porcelain=v1 --untracked-files=all
if ($LASTEXITCODE -ne 0 -or $estado) { throw 'A pasta do lançador tem alterações locais.' }
& (Join-Path $pasta 'tools\Atualizar Granitrans Teste.cmd')
if ($LASTEXITCODE -ne 0) { throw 'A atualização não foi concluída.' }
Invoke-Item -LiteralPath (Join-Path $pasta 'tools')
```

## Abrir a janela de teste

Faça duplo clique em [Abrir Granitrans Teste.cmd](../tools/Abrir%20Granitrans%20Teste.cmd) e escolha uma opção no terminal. Mantenha o terminal aberto enquanto usa a janela de teste.

| Opção | O que pode verificar | Acesso externo |
| --- | --- | --- |
| **1 — Simulação** | Leitura fictícia, revisão, correções, PDF no desktop e TXT no telemóvel. Prima Enter para escolher esta opção. | Os pedidos são servidos ou bloqueados localmente. |
| **2 — Autenticação** | Selecione **Verificar autenticação** na faixa de teste. Inicie sessão com um endereço autorizado e o PIN do Cloudflare Access. Confirme a mensagem «Identidade e sessão verificadas. Nenhuma guia foi enviada.». | A janela contacta o Worker e o Access. A extração fica bloqueada. |
| **3 — Extração real** | Depois de autorização, selecione um caso e escreva `EXTRAIR` no terminal. A janela anexa a guia escolhida. Confirme os destinos fictícios e selecione **Analisar guias**. | A janela permite um único pedido de extração real por abertura. O pedido pode consumir quota e ter custo. |

A janela temporária apresenta a faixa **Granitrans v0.3.3 — Ambiente de testes**, seguida do modo selecionado. O endereço mostrado é `https://mmarcelino80.github.io/granitrans-packing-lists/`. Só nessa sessão do navegador a aplicação vem da cópia local, com a origem HTTPS que o Worker admite. Os pedidos autorizados ao Worker e ao Access seguem para os serviços reais, com TLS e as respetivas políticas de acesso. Use o PIN diretamente na janela Cloudflare.

O lançador reutiliza a pasta de testes da v0.2 e mantém as revisões isoladas. A simulação aceita apenas os três ficheiros sintéticos com conteúdo idêntico ao original. Uma captura nova pode ser colada e removida na interface, mas terá outro hash e ficará excluída da análise nesse modo.

A opção **Extração real** precisa de uma autorização própria e de um Worker com extração e chave já configuradas. Escrever `EXTRAIR` habilita o envio daquela guia quando selecionar **Analisar guias**. O lançador verifica o formato, o tamanho e o hash do ficheiro selecionado, incluindo os bytes do pedido antes do envio.

Os PDFs e TXT exportados ficam na pasta **Transferências** configurada no Windows. O terminal mostra «Exportação guardada em» com o caminho do ficheiro persistente, por exemplo `20261126 - PACKING LIST - Descarga em Negrais.pdf`. Se já existir um ficheiro com esse nome, o lançador guarda a nova versão com um sufixo numérico. Os ficheiros guardados continuam disponíveis depois de fechar a janela e o lançador.

## Plano de aceitação

Na v0.3.3 use apenas **Simulação** para a revisão. Observe o cronómetro junto a **Analisar guias** e confira a versão no cabeçalho. As três guias do lançador continuam disponíveis. O caso adicional das 16 chapas usa uma resposta sintética em `tests/fixtures/desktop-v032.mjs`. Execute `node --test desktop-routing.test.mjs` para conferir as quantidades e os destinos. O ensaio `test_synthetic_sixteen_slabs_approve_without_edits` usa a interface e verifica o PDF descarregado.

Experimente primeiro os passos no modo de simulação. Comece com uma expedição vazia e anexe uma das três [guias fictícias incluídas](../tests/fixtures/gpt-6-luna/) em `%LOCALAPPDATA%\GranitransV02Teste\app-<SHA>\tests\fixtures\gpt-6-luna`. Compare os dados linha a linha com o [resultado esperado](../tests/fixtures/gpt-6-luna/expected.json). Registe um resultado por caso e por critério. A simulação valida a interface. A qualidade do modelo é avaliada quando executar o mesmo caso no modo de extração real autorizado.

| Caso | Destinos para a rota | O que verificar antes de corrigir |
| --- | --- | --- |
| **1 — foto-guia-espessura.png** | Braga → Negrais | Confirme a descarga física em Negrais e o destino final Loulé. O documento é em português. Confira as 3 chapas, os 12 mm na primeira linha e a ausência de espessura na segunda. |
| **2 — foto-guia-ilegivel.jpg** | Valence → Paris | Confirme o documento em português e francês. A quantidade tapada deve bloquear a aprovação. No desktop, consulte a guia, corrija o texto e confirme os avisos explicitamente. |
| **3 — guia-duas-paginas.pdf** | Coimbra → Santiago | Confira as duas páginas, os materiais destinados a Paris e Loulé e os totais documentais. O título e o texto de logística são em espanhol. |

No desktop, anexe os três ficheiros na mesma sessão e confira os três resultados independentes. Como estes exemplos antigos não têm número estruturado, abra **Conferir números das guias** e, só nesta simulação, introduza 00001, 00002 e 00003 nos respetivos ficheiros. Verifique a data e confirme a conferência dos avisos de cada descarga. Altere o texto de um resultado aprovado e verifique que a exportação fica bloqueada até voltar a aprovar. Compare o PDF com o texto final. No mobile, selecione Paris antes de analisar o JPG e confirme o aviso e a introdução bilingue.

No mesmo lote, os avisos do JPG bloqueiam apenas Paris. Aprove e descarregue Negrais e Santiago. Depois, confira a guia de Paris, corrija o texto e confirme os avisos nesse resultado antes de o aprovar. Uma guia ainda sem descarga identificada bloqueia a aprovação e a exportação enquanto não for analisada ou retirada da seleção.

No PDF de Santiago, confira «8 caballetes de hierro (PEDIDO; CEPILLAR)». No de Paris, confira a unidade «palette» e o acabamento «Satiné». Confirme que as designações comerciais e os códigos se mantêm. Para testar a paginação, acrescente várias linhas com acentos dos três idiomas, volte a aprovar e verifique a última linha do PDF.

## Registar tempo, resultado e custo

O terminal e o ficheiro local `%LOCALAPPDATA%\GranitransV02Teste\leituras.csv` registam o modo, a hora UTC, o caso fictício, o estado e a duração de `/extract`, incluindo o envio e a receção. O tempo de login fica fora dessa medição. Registe separadamente o resultado da conferência de cada caso. Guarde apenas o código do caso, o tempo, a contagem de critérios cumpridos e os nomes dos campos que precisam de revisão.

Para uma extração real autorizada, use o painel **Usage** da OpenAI na conta do projeto Granitrans. Filtre pelo projeto, pelo modelo `gpt-6-luna` e pelo período UTC do ensaio. Registe os totais de pedidos, tokens de entrada e saída e custo apresentado. Os tokens de raciocínio já contam na saída. Se o painel agregar vários pedidos no mesmo período, registe o total agregado e a contagem de pedidos. Associe um valor a uma guia apenas quando a janela de medição separar esse pedido. Mantenha os tempos do navegador separados do custo da API. [Painel de utilização da OpenAI API](https://help.openai.com/en/articles/10478918-api-usage-dashboard)

Guarde o CSV e as notas de aceitação no computador. Nas partilhas, limite-se a resultados agregados e identificadores de casos fictícios. Introduza os PINs na janela Cloudflare e mantenha os dados de sessão e documentos fora dos registos. Feche a janela de teste e o terminal no fim da sessão.

## Preparar um ZIP para revisão

Crie o ZIP depois de guardar o código no Git. O comando escreve o SHA completo no manifesto e recolhe os ficheiros desse commit. Envie o commit para a branch de revisão antes de distribuir o pacote, para que o instalador possa descarregá-lo.

```sh
python3 -B tools/package_private_preview.py --revision HEAD --output Granitrans-Teste-Windows.zip
```

## Nova lista e catálogo no desktop

Use apenas ficheiros sintéticos nesta sessão temporária. Confira a versão no topo direito e abra a engrenagem. Escolha um pequeno CSV fictício com o cabeçalho `Cod.Codigo,Nome.0` e duas colunas. Confira o resumo, instale e volte a abrir a janela de definições. A sessão de simulação é isolada e pode perder os dados ao fechar. A versão publicada continuará independente.

Na simulação, anexe uma guia, comece uma nova lista e cancele para confirmar que os dados se mantêm. Analise, confira e guarde o PDF. Após a limpeza, o catálogo continua instalado. O teste `python -B -m unittest discover -s tests -p test_catalog_desktop.py -v` simula a leitura de um código, uma correção, uma divergência e uma falha de atualização. O teste `node --test article-catalog.test.mjs catalog-match.test.mjs` gera registos fictícios em memória.
