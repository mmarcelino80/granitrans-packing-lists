# Granitrans Packing List v0.3.2 Desktop

Revisão para aprovação em `codex/desktop-v032`. Base de produção v0.3.1 em `c33b098dc29c56dcc3daa6d94481d4fa2a4962d2`. Os testes usam dados fictícios e respostas simuladas. A publicação requer autorização separada para o SHA exato da PR.

## Reprodução e diagnóstico

Com a mesma leitura sintética de 16 artigos, a v0.3.1 apresentou 16 unidades por confirmar. A unidade vazia impedia o agrupamento mesmo quando a designação começava por «Chapa». Os avisos chegavam à conferência antes de se resolver a unidade, os destinos dependiam do campo estruturado e o texto variável dos lotes e das áreas podia separar artigos equivalentes. Esta reprodução isola a etapa posterior à leitura. A causa de uma eventual omissão do modelo numa imagem real continua por determinar.

Na v0.3.2, o teste [das 16 chapas](../desktop-routing.test.mjs) compara o texto completo, segue cada linha até à origem e reconcilia 16 ch e 49,36 m². Os totais deliberadamente errados continuam a gerar avisos. A [resposta fictícia](../tests/fixtures/desktop-v032.mjs) usa nomes de ensaio. A [regressão no navegador](../tests/test_private_preview_downloads.py) aprova sem edição e compara o texto com o PDF descarregado.

| Destino | Quantidades por linha | Observação |
| --- | --- | --- |
| Coimbra | 5 + 1 | Encomendas distintas |
| Braga | 2 | Encomenda |
| Lyon | 2 | Encomenda e escovagem antes de enviar |
| Negrais | 1 + 5 | STOCK e STOCK com observação FRANÇA |

O resultado tem seis linhas, quatro destinos e zero avisos. A mesma guia anexada duas vezes conta uma vez. Linhas iguais no mesmo documento representam quantidades a somar.

## Percurso da leitura

- O Worker pede linhas individuais, evidência de unidades, designações, códigos, quantidades, instruções e dúvidas. O esquema, as validações, o modelo, o esforço e as quotas mantêm-se. Foram preservadas as instruções mobile.
- [O registo comum](../worker/warehouses.mjs) contém os 11 locais e as variantes aprovadas. A identificação é exata após normalização. Valence e Lyon têm a mesma identidade. O rótulo original é mantido quando possível. Em conjunto usa-se «Valence / Lyon» e, no nome de ficheiro Windows, «Valence - Lyon».
- [O encaminhamento](../desktop-destinations.mjs) distingue os campos físicos, o destino explícito e as observações. França é uma observação. Na ausência de indicação ou dúvida, aplica-se a descarga. Logística é autónoma, incluindo no transbordo. Só Negrais e Logística podem partilhar o PDF, com duas aprovações e quebra de página.
- [A normalização](../desktop-materials.mjs) recupera unidades no início do artigo, separa Qnt e áreas suplementares, conserva vendas em m² e protege códigos, intervenções e clientes. A espessura impressa vem da descrição. Cada total é comparado com linhas normalizadas antes da soma dos artigos equivalentes. Uma área parcial das chapas nunca serve de total físico.
- Apenas as situações resolvidas perdem o aviso. Destinos contraditórios, clientes duvidosos e unidades incompatíveis continuam sujeitos a conferência. Cada agrupamento conserva em memória o documento, página, linha e conteúdo de origem. A deduplicação por SHA-256 só reconhece anexos com bytes idênticos.
- O cronómetro usa `performance.now()` desde o clique até à preparação da conferência. O intervalo de 100 ms e a mudança de visibilidade atualizam o mostrador pelo tempo real decorrido. A finalização remove ambos, incluindo em erro ou cancelamento. O tempo final permanece junto ao botão. A média divide o total pelos sucessos novos. Não há média com zero sucessos. O registo `granitrans-analysis` guarda apenas durações na sessão, incluindo `loginMs` e `requestMs`. O PDF e o fluxo mobile mantêm-se independentes.

## Validação em Windows

| Verificação | Resultado |
| --- | --- |
| `node --test --test-reporter=spec` com Poppler | 149 aprovados, zero omissões |
| `python -B -m unittest discover -s tests -v` | 71 aprovados, zero omissões, incluindo Chromium e Firefox |
| `npm --offline --prefix worker run build` | Compilação concluída |
| `npm --offline --prefix worker run test:runtime` | Workerd aprovado com fornecedor e quotas simulados |
| Edge 159 em perfil isolado | 24 ensaios de navegador repetidos, todos aprovados |
| Exportador da aplicação | Quatro ficheiros, cinco páginas A4 e 23 quadrados de 8 pt. Margem mínima de tinta de 43 pt. Conferência no Edge e no Acrobat Reader dos três regimes de idioma e da paginação |

No Edge, cinco guias distintas e uma cópia deram origem a cinco pedidos, com pico de três. Terminaram pela ordem 2, 4, 3, 5, 1. Após uma falha 502 simulada, só a segunda voltou a ser enviada. Confirmaram-se a ordem de apresentação, o fecho da janela, o tratamento de falhas, a reutilização, o cancelamento e a recuperação após um salto de relógio simulado sem atualizações intermédias.

## Desempenho e limites

As instruções de desktop passaram de 5 178 para 3 326 bytes em UTF-8. O esquema de 2 665 bytes mantém-se. Em três casos sintéticos PNG, JPEG e PDF, cada pedido JSON foi 1 857 bytes mais curto. Os três pedidos mobile mantiveram-se idênticos. Estes valores são tamanhos em bytes. A contagem de tokens e o tempo de inferência continuam por medir.

Para medir ganhos, separar a espera pelo fornecedor, o processamento do Worker e o trânsito da janela com métricas só numéricas. Comparar mediana e percentil 95 por tamanho e número de linhas. Avaliar campos mais curtos, remoção de duplicação e codificação Base64 nativa com alternativa compatível. Exigir equivalência dos bytes e da leitura de códigos, unidades, destinos, clientes e observações. Uma redução de resolução pode prejudicar caracteres pequenos. O paralelismo reduz a espera em lotes e mantém o custo de uma leitura individual.

## Publicação e reversão futuras

Executar apenas mediante aprovação da revisão exata. Não reutilizar sem adaptação o procedimento vinculado ao SHA da v0.3.1.

1. Confirmar o SHA aprovado da PR, a árvore, os testes, a base de main e o estado do Pages. Registar o recibo e o UUID que recebe 100% do tráfego do Worker Granitrans v0.3.1. Parar se a base, a revisão, a configuração ou o tráfego tiverem mudado.
2. Compilar numa cópia limpa da revisão aprovada com o lockfile do Worker, incluindo worker/warehouses.mjs. Guardar o SHA-256 do bundle. Verificar no TOML privado a identidade do Worker, origens, Access, segredos por nome e tipo, modelo gpt-6-luna, esforço medium, extração ativa, contador existente e limites de 25 por utilizador e 50 globais por dia UTC. Manter os valores privados fora dos registos.
3. Com curl.exe do Windows, sem seguir redirecionamentos, verificar os GET anónimos de /auth, /session-check e /extract. Exigir HTTP 302 para o domínio e caminho de login do Access previstos. Validar também a sessão autorizada sem enviar guias.
4. Adaptar as verificações de revisão do procedimento anterior ao novo SHA. Carregar uma única candidata com Wrangler, mantendo as variáveis, sem migrações nem alterações de segredos ou segurança. Confirmar etiqueta, bindings e namespace das quotas. Guardar o UUID. Reconfirmar o tráfego antes de o passar a 100% para a candidata. Perante uma resposta incerta, consultar o estado antes de qualquer repetição. Revalidar o Access e a sessão.
5. Tornar a PR pronta e integrar condicionando a operação ao SHA aprovado. Confirmar os dois pais e a árvore do commit de integração. Aguardar o sucesso do GitHub Pages e comparar os 35 endereços com o Git, incluindo a raiz, index.html, desktop-destinations.mjs, worker/warehouses.mjs, manifestos e ícones. Conferir v0.3.2 no topo direito da janela do Windows, o fluxo mobile, o Worker ativo e a sessão sem extração real.
6. Se houver falha antes da integração, conservar o frontend v0.3.1 e repor o UUID anterior apenas se a candidata registada estiver a receber todo o tráfego. Depois da integração, reverter primeiro o commit de integração por PR própria com o primeiro pai como referência. Confirmar os 33 endereços da v0.3.1 no Pages e depois repor o Worker anterior. Revalidar tráfego, bindings e Access. Perante alterações concorrentes, reconciliar o estado antes de intervir. Preservar o histórico e o contador de quotas.

A validação desta revisão não alterou a produção, o mobile, as quotas, os segredos ou o Access. Não foram efetuadas chamadas reais à OpenAI. A Câmara Remota ficou fora desta revisão.
