# Granitrans — Packing List

[Desktop v0.4.0 · Câmara Remota, QR local e operação](docs/desktop-v040.md)

Aplicação de logística interna da Granitrans para Portugal, Espanha e França. Permite preparar, conferir e exportar uma packing list por descarga física.

## Instalar no Windows

1. Abra a [aplicação publicada](https://mmarcelino80.github.io/granitrans-packing-lists/) no Microsoft Edge.
2. Selecione o ícone de instalação na barra de endereço ou abra **… → Aplicações → Instalar Granitrans — Packing List**. Confirme **Instalar**.
3. Na janela de instalação, escolha **Criar atalho no ambiente de trabalho** e **Afixar à barra de tarefas**. Pode também gerir estas opções em `edge://apps`.

O atalho com o camião abre a aplicação numa janela própria. A análise requer ligação à Internet e autenticação no Cloudflare Access. No desktop, confira o documento de cada descarga, aprove-o e descarregue o PDF. Abra o PDF para imprimir.

## Pré-visualizar

A partir do diretório que contém a pasta `granitrans-packing-lists`, execute:

```sh
python3 -m http.server 8000
```

Abra `http://localhost:8000/granitrans-packing-lists/`. Se a cópia local tiver outro nome, use esse nome no endereço. Os caminhos relativos também permitem servir o projeto em `/granitrans-packing-lists/` no GitHub Pages.

Para rever a v0.3.3 numa sessão privada do Edge, consulte o [guia de instalação e testes no Windows](docs/testar-v03-windows.md). O lançador abre em modo de simulação por predefinição.

## Leitura assistida no desktop v0.3.3

Consulte o [relatório de implementação, testes e publicação](docs/relatorio-v033-desktop.md).

1. Capture a guia com **Windows + Shift + S** ou **Print Screen** e cole com **Ctrl + V** na aplicação. Repita para as guias seguintes. Pode também selecionar ou arrastar JPG, PNG e PDF para a zona de carregamento.
2. Retire os anexos indesejados pelo botão × de cada linha. Só **Analisar guias** inicia o envio. A janela do Cloudflare confirma a sessão e transporta as guias. Fecha no fim da análise confirmada. Se o navegador bloquear o fecho, aguarde a indicação de que já pode fechá-la.
3. Confira cada descarga com as guias originais. A aplicação apresenta o **Local de Carga** na linha **De**, seguido dos destinos finais. As descargas em Portugal usam português, em Santiago usam espanhol e nas instalações francesas usam português e francês. A unidade de chapa é **ch**. As áreas só aparecem como quantidade principal dos materiais medidos em m².
4. Abra **Conferir números das guias** para comparar cada ficheiro com o original. Corrija o número nesse campo, incluindo a série e os zeros à esquerda. A aplicação atualiza a origem correspondente sem alterar os materiais.
5. Se a data faltar ou divergir, preencha **Data de carregamento** ou corrija a data no texto de cada descarga em DD/MM/AAAA. A data aprovada determina o prefixo do PDF, por exemplo `20261215 - PACKING LIST - Descarga em Paris.pdf`.
6. Edite o texto, confira os avisos e aprove cada descarga física. Negrais e Logística têm aprovações separadas e partilham um PDF quando ambas estão presentes e têm a mesma data. No PDF, Logística começa numa página nova depois de Negrais. As restantes descargas são independentes. Uma edição exige nova aprovação da secção alterada. Guias pendentes ou sem descarga identificada suspendem a exportação.
7. Depois de guardar os PDFs, selecione **Novo Packing List** junto à data. Confirme para limpar a lista ou escolha **Cancelar** para continuar a trabalhar. O mesmo ficheiro já concluído fica protegido de nova leitura nesta janela durante 24 horas.

### Catálogo facultativo do desktop

Na engrenagem ao lado da versão, escolha **Importar catálogo** e selecione o CSV com as colunas `Cod.Codigo` e `Nome.0`. Reveja os totais antes de instalar ou substituir. **Remover catálogo** pede confirmação. Sem um catálogo, a análise prossegue normalmente. Uma divergência exige a conferência da linha assinalada. Pode comparar o texto recalculado com as edições que já fez.

O ficheiro deve permanecer fora do repositório. O catálogo fica em IndexedDB no perfil do navegador e só é consultado localmente. Outras aplicações na mesma origem podem aceder aos dados. Recomenda-se uma origem exclusiva e um perfil de trabalho reservado. Consulte os [riscos, recuperação e condições de utilização](docs/relatorio-v033-desktop.md#privacidade). Nas simulações utilize apenas artigos fictícios.

### Análise e conferência

O desktop processa até três pedidos simultâneos e conserva a ordem dos anexos. Quando uma guia falha, mantenha os anexos e volte a analisar para recuperar apenas o que ficou por concluir. As leituras confirmadas continuam disponíveis nesta janela. O cronómetro mede desde o clique até à conferência, incluindo a autenticação. A média divide o tempo total pelas guias novas lidas com sucesso. Os tempos individuais ficam em memória para diagnóstico.

A aplicação reconhece as unidades pela designação, separa as quantidades físicas das áreas suplementares e soma os artigos equivalentes. Lyon e Valence identificam o mesmo armazém. França é uma observação. O destino final passa a ser a descarga física quando não há outro destino indicado nem dúvidas. Confira sempre os artigos, os tratamentos e os avisos com as guias originais.

## Telemóvel · v0.5.0

Abra a mesma aplicação no Safari do iPhone ou no Chrome do Android. Adicione-a ao ecrã principal. Se o sistema abrir a autenticação numa janela separada e não regressar à aplicação, utilize o navegador normal.

1. Toque nos destinos pela ordem de descarga. Valence e Lyon representam a mesma paragem. Se a data faltar, confirme-a com as guias.
2. Fotografe ou selecione os ficheiros. Para HEIC, o dispositivo precisa de conseguir ler a imagem. Em caso de incompatibilidade use JPEG. Só **Analisar guias** inicia a leitura. A autenticação usa o endereço profissional autorizado. Mantenha esta janela aberta durante o trabalho.
3. Confira a lista bilingue. Use **Corrigir dados das guias** para resolver divergências antes de editar o texto final. Se uma leitura falhar, pode rever os resultados anteriores. Resolva as pendências antes de aprovar.
4. **Abrir email** prepara a mensagem para o destinatário de logística. Para mensagens extensas, use **Copiar texto**, abra o email e cole a lista no corpo. Confira o conteúdo antes de enviar no cliente de correio. A aplicação não envia emails automaticamente.

O lançador privado usa resultados sintéticos no modo predefinido.

## Preparar uma expedição no modo manual local

1. Confirme a data de carregamento. Toque nos destinos pela ordem da rota. Pode retirar um destino e voltar a selecioná-lo para o colocar no fim. Use **Outro destino/armazém** para introduzir os nomes adicionais.
2. Selecione guias JPG, PNG ou PDF, ou fotografe cada guia com a opção **Fotografar guia**. Pode remover ficheiros antes de exportar. As guias ficam na memória do separador durante a sessão. Se a leitura assistida estiver ativa, pode analisar as guias, rever as sugestões e escolher as linhas que pretende aplicar.
3. Adicione os materiais no cartão de cada destino. Registe as designações, acabamentos, referências e observações nos campos correspondentes. A revisão mostra totais separados por unidade. No TXT, só são somadas linhas com o mesmo destino, unidade, descrição completa e observações.
4. Reveja a pré-visualização e selecione **Aprovar TXT**. Use **Gerar TXT** para descarregar o ficheiro em UTF-8. Qualquer alteração à data, à rota, à introdução ou aos materiais exige nova aprovação.
5. Use **Partilhar TXT** quando o navegador num contexto seguro suportar partilha de ficheiros. Para enviar por email, a alternativa **Partilhar por email** prepara uma mensagem para `mralo@granitrans.pt`. Anexe o TXT descarregado se o cliente de email não o tiver recebido através da partilha e envie a mensagem no próprio cliente.

O botão **Carregar dados fictícios** está disponível numa expedição vazia. Durante a demonstração, a interface e a pré-visualização identificam os dados fictícios e os controlos de aprovação, exportação e partilha ficam desativados. **Limpar dados fictícios** pede confirmação antes de descartar as alterações da demonstração e abrir uma expedição vazia. Atualizar ou fechar a página limpa a sessão.

## Código e testes

- `index.html` e `styles.css` definem a interface responsiva.
- `app.mjs` gere a sessão, a revisão, a exportação e a partilha.
- `packing-list.mjs` contém as regras de rota, validação, agregação e geração de texto.
- `guides.mjs` verifica os ficheiros e atribui nomes sequenciais às imagens coladas, mantendo os bytes recebidos.
- `desktop-materials.mjs` trata as linhas e confere os totais por unidade, página, destino e guia. `logistics.mjs` organiza as secções e `logistics-ui.mjs` acompanha a revisão por descarga.
- `worker/` contém o serviço separado para autenticar, limitar e analisar guias com `gpt-6-luna` na Responses API. A configuração em `extraction-config.mjs` liga a análise ao Worker apenas na página de produção da Granitrans. As cópias locais mantêm o modo manual.

Para configurar contas, credenciais, custos e primeiros testes, consulte o [manual de ativação da leitura de guias](docs/ativar-extracao.md).

A leitura usa raciocínio `medium` e preserva a resolução das fotografias com `detail: "original"`. A espessura vem apenas da descrição do artigo. A coluna «Esp» é ignorada. Até dois utilizadores podem analisar 25 guias cada por dia UTC, com um máximo global de 50. Uma guia ilustrativa com 8 000 tokens de entrada e 3 000 de saída, incluindo raciocínio, custa cerca de USD 0,0023 à tarifa padrão. A 1 500 guias em 30 dias, o custo indicativo é de USD 3,45, antes de créditos ou impostos. A organização Granitrans dispõe de créditos associados à subscrição ChatGPT. O funcionamento da aplicação é independente desses créditos.

Com Node.js 20 ou posterior, instale as dependências do Worker e execute os testes locais. Os fornecedores externos são simulados.

```sh
npm ci --prefix worker
node --test
npm --prefix worker run test:runtime
```

Os testes de navegador usam Python e Playwright. Instale os navegadores com `python3 -m playwright install chromium firefox` e execute `python3 -B -m unittest discover -s tests -v`. Os testes simulam o Access e executam o HTML de autenticação do Worker compilado em Chromium e Firefox. Os fluxos da aplicação usam o caminho `/granitrans-packing-lists/`.

O teste gráfico de PDF compara os glifos renderizados pelo Poppler e pelo MuPDF com as fontes originais. Para o executar, tenha `pdftoppm` e `pdftotext` no `PATH` e os módulos Python `PyMuPDF` e `Pillow` instalados.

As [guias sintéticas e os resultados esperados](tests/fixtures/gpt-6-luna/) servem de referência para a futura validação real. Os testes locais usam respostas simuladas.

Os ícones são do Bootstrap Icons 1.13.1, com a licença em `assets/bootstrap-icons.LICENSE`.

## Identidade visual

O cabeçalho usa o logótipo oficial fornecido em `Logotipo GRANITRANS.png`. O ficheiro para desktop exclui o endereço do site. No fluxo mobile publicado, o cabeçalho apresenta Packing List e a versão, sem logótipo.

O desktop usa o camião branco sobre vermelho uniforme com o símbolo oficial. O manifesto e o favicon referem ficheiros versionados de 16, 24, 32, 48, 192 e 512 píxeis. Para os regenerar, depois de instalar as dependências do Worker, execute `node tools/build-pwa-icons.mjs <caminho-do-PNG-aprovado>`. O manifesto mobile, o favicon mobile e o atalho iOS conservam os recursos da v0.2. A identidade, o endereço inicial e o âmbito da aplicação instalada continuam em `/granitrans-packing-lists/`.

Depois da publicação, abra a aplicação com ligação à Internet. Se o Edge mantiver o ícone antigo, consulte o menu **…** da aplicação e aceite a atualização do ícone quando for proposta. Feche e volte a abrir a aplicação. O novo ícone pode ficar pendente até haver confirmação.
