---
name: huggingface-hub-guide
description: Chain hfhub_* tools to check a license across a model's lineage, choose a weight file within a size limit, find derivatives, pin or compare revisions, audit which files run code on load, or plan a copy of a Space. Use when an answer about a Hugging Face repository depends on more than one revision, file, or linked repository, when a repository is gated, or before reporting that nothing matches.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.0"
---

## Scope

Use the Hub to establish what a public model, dataset, or Space holds and what its author says about it. Files, sizes, hashes, and commits are observed. Licenses, base models, training datasets, papers, and languages are declared, so attribute any conclusion that rests on them. The tools do not run models or query dataset rows. When an author declared a dataset's columns, splits, and row counts, they are under `dataset_info` in section 0 of its card.

## Identifiers

| Needed identity | Where to obtain it |
|:--|:--|
| A repository's current ID | The `repo_id` that `hfhub_get_repo` returns. A card can still name a parent by a former ID. |
| A fixed version | `commit` from the record or from a card or file read, or a ref's `commit` from `hfhub_list_refs` |
| A file behind a Hub link | Split `huggingface.co/datasets/{repo_id}/blob/{revision}/{path}` into its parts. A link without `datasets/` or `spaces/` names a model. |

## Gates

1. **Pin a commit before citing anything.** Pass one full commit hash as `revision` to every card, file, and listing read. A branch can be named like a release and still move. The record describes only the head of main, so its license, tags, sizes, and scan do not cover an older revision. For that one, read section 0 of the card and the license file at its commit.
2. **Read the terms before clearing a license, at every step of the lineage.** Compare `licenses`, `license_name`, and the card with the license file at the pinned commit, since `license_link` can lead to main instead. If they disagree, report each statement and leave the conflict open. Several values in `licenses` do not say whether they are alternatives or cover different parts, so look in the card. With no declared license and no license text, report that no permission was found. Then follow `base_models` upward and repeat: a quantized copy can declare `apache-2.0` while its base model allows research use only. When `unlisted_card_keys` names `base_model`, the card declares parents the Hub did not link, so take the full list from section 0.
3. **Use the ID spelling each lineage filter matches.** `base_model` needs the parent's current ID. A former ID returns an empty page that does not mention the rename, so resolve the parent first. If its `derived_model_counts` are above zero and the search is empty, the filter is at fault. `trained_on_dataset` and `uses_model` match what authors typed: search the current ID, former IDs, and the bare name, then merge the rows. Rows from one spelling do not show that the others are empty. Leave out `base_model_relation` when the list must be complete, because a fine-tuned model can be labeled `quantized`.
4. **Answer a size question with the field that measures it.** `folder_bytes` covers one revision but counts the weights again for each format published. `stored_bytes_all_revisions` includes history and is never a download size. Choose a GGUF file by its own `size_bytes`, since each quantization is a complete model. Files numbered like `00001-of-00004` are parts of one set, so add them.
5. **Check formats even when the scan is clean.** `flagged_files` can be empty beside pickle weights, which can run code when loaded. Treat `.pt`, `.pth`, `.ckpt`, `.pkl`, and PyTorch `.bin` files as pickle. Other tools use `.bin` too: `openvino_model.bin` belongs to the `.xml` beside it. A `custom_code` tag, or `auto_map` in `config.json`, points to Python files that a loader can import, whatever the weight format.
6. **Say what a gated repository withheld.** A LICENSE file in its listing has not been read, and its weights have no hash to compare. Look for the terms in section 0 of the card, often under `extra_gated_prompt`. Approval belongs to a person's huggingface.co account, and no token given to this server opens gated files.
7. **Test an empty search before reporting absence.** It shows only that no public repository carries those exact tags and ID words. A tag filter also drops every repository whose author left that tag out. Check `appliedFilters`, retry with the one filter that matters most, and state the filters in the answer. A ranking has the same limit: "most downloaded" means among the rows the filters matched.

## Core chain

Resolve or find the repository → pin its commit → read what the author declares → check it against the files at that commit → follow the lineage when license or origin matters → report the repository ID, the commit, and which facts are declared.

## Workflows

**Go from a paper to one file.** Search models by `arxiv_id`, adding `author` to separate the original checkpoints from conversions that carry the same paper tag. Search `base_model` with the `gguf` tag for conversions of the chosen checkpoint. List a candidate's files at its commit and pick one by size. Walk `base_models` back to the original for licenses and attribution, and record the file's path, `sha256`, and commit.

**Compare two revisions.** Take both commits from `hfhub_list_refs`. List the same folder at each, following every page, and match entries by `path` to find what was added, removed, or changed. A different `sha256` shows that the bytes changed, not what changed in the data. Small text files have no hash, so read both versions even when the sizes agree. Read the changelog in the later card for the author's reason, and open any notice it links to.

**Approve files for a build.** Read the record with `security_scan` on, list the whole tree at its commit with last commits, and sort the weight files by gate 5. `last_commit` is the commit that added a file only if nothing changed the file afterward. An older commit needs its own listing, and the scan does not cover it. Approve named paths with their hashes at one full commit.

**Plan a copy of a Space.** Take the SDK version, entry file, hardware, and linked models from the record, then read the entry file and `requirements.txt` at its commit. An open version range there can install newer packages than the running Space uses. Check the entry file for models the record does not link. `hardware` is the current setting, not a stated minimum. Open each model's record for its own license.
