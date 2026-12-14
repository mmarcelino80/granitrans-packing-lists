# Granitrans — Packing List v0.3 Desktop

Revisão preparada a partir da v0.2 publicada, commit `9613f7d` de `main`. A branch `codex/packing-list-v03-desktop` inclui a interface e o código do Worker para revisão conjunta. **A produção e o Worker publicado continuam na versão anterior.**

## Fluxo de trabalho

- **Anexar guias.** Ctrl + V adiciona imagens PNG ou JPEG com numeração sequencial. A aplicação conserva os bytes entregues pelo navegador, sem redimensionamento nem ficheiro intermédio. É possível remover cada anexo, arrastar ficheiros ou selecioná-los. A colagem de texto no editor mantém o comportamento do navegador. Só o botão **Analisar guias** inicia o envio.
- **Conferir materiais.** A designação fornece a espessura. A coluna «Esp» continua excluída. O resultado elimina identificadores de lote, quantidades e destinos repetidos, áreas acessórias e referências duplicadas ao cliente. Mantém as referências de artigo e distingue clientes, destinos, unidades, espessuras, acabamentos e instruções de manuseamento.
- **Conferir totais.** As contagens de chapas incluem os encostos. A unidade é **ch** nos três idiomas do desktop. Os totais são comparados por guia, página, destino e unidade, antes do agrupamento. Quando faltam as áreas individuais, a aplicação evita comparar os m² globais com uma contagem de chapas. Mantém os m² quando são a unidade principal do artigo.
- **Aprovar por descarga.** O PDF inclui o Local de Carga e separa os destinos finais de cada origem. Uma origem incerta fica por confirmar na respetiva guia e exige correção. A aplicação mantém a revisão de avisos, edição manual, aprovações independentes e downloads persistentes. A descarga física determina o idioma de Portugal, Espanha ou França.
- **Autenticar.** A janela verifica a identidade e a sessão e pede ao navegador que devolva o foco à aplicação. O canal de envio depende dessa janela para manter o cookie Access e o token no domínio do Worker. Por isso, o fecho ocorre após a última resposta confirmada do lote. Numa verificação só de autenticação, o fecho é imediato após a confirmação. Falhas e sessões inconclusivas mantêm a janela aberta. Se o navegador impedir o fecho, aparece uma indicação para a fechar manualmente.
- **Preservar o mobile.** Mantêm-se o manifesto e ícones anteriores, a fotografia de guias, a rota francesa, o TXT bilingue e o email. Uma janela estreita da PWA instalada no Windows mantém o fluxo desktop.

## Validação local em 14/12/2026

| Verificação | Resultado |
| --- | --- |
| `node --test` com Poppler | 103 passaram, sem omissões |
| `npm --prefix worker run test:runtime` | 1 passou no workerd local |
| `python -B -m unittest discover -s tests -v` | 64 passaram, sem omissões, incluindo Chromium e Firefox |
| Repetição dos testes de interface e configuração no Edge 159 | 16 passaram, já incluídos nos 64 |
| Acrobat Reader de 64 bits no Windows | Três PDFs A4 abertos e verificados visualmente em português, espanhol e português/francês |
| Fontes, texto e paginação | Noto Sans Regular e Bold completas incorporadas, logótipo oficial e contornos de glifos verificados com Poppler e MuPDF |

Os casos sintéticos incluem cinco lotes do mesmo artigo, oito chapas (1 + 5 + 2 de encosto), clientes e armazéns distintos, colagens sucessivas, remoção, arrastamento, duplicados, reanálise parcial, falhas de sessão, edição e nova aprovação. O teste de colagem usa eventos de navegador com ficheiros sintéticos e verifica os bytes por SHA-256. A captura do Windows e a área de transferência pessoal ficaram fora do teste.

## Atualização do ícone no Edge

O camião branco usa o símbolo original da Granitrans e um fundo uniforme. Os novos ficheiros têm URLs versionados nos tamanhos 16, 24, 32, 48, 192 e 512. A identidade, o endereço inicial e o âmbito da PWA permanecem iguais.

A instalação em uso foi consultada apenas para confirmar o identificador e o ícone antigo. Numa instalação local temporária da v0.2, o Edge reconheceu o manifesto da v0.3, obteve os seis recursos e manteve os novos ícones pendentes após o fecho da janela. A instalação de teste foi removida.

**Após a publicação aprovada**, abra a PWA com ligação à Internet. Se o Edge mostrar uma atualização no menu **…**, reveja e aceite o novo ícone. Feche e volte a abrir a aplicação. A troca efetiva do atalho de produção só pode ser confirmada depois da publicação. Veja a [gestão de aplicações no Edge](https://learn.microsoft.com/microsoft-edge/progressive-web-apps/ux) e o [comportamento das atualizações de identidade no Chromium](https://developer.chrome.com/blog/improvements-to-web-app-updates).

## Limites e publicação

As respostas do Access e da OpenAI foram simuladas. A precisão da leitura de guias comerciais não foi avaliada. As instruções adicionais de extração são exclusivas do desktop. Mantêm-se o modelo `gpt-6-luna`, `store: false`, a resolução original, a duração da sessão, a proteção contra duplicados e os limites de 25 guias por utilizador e 50 no total por dia UTC. Nenhuma credencial, configuração privada ou guia comercial integra a alteração.

A interface e o Worker devem ser publicados de forma coordenada após aprovação. Até lá, a versão em produção permanece inalterada.
