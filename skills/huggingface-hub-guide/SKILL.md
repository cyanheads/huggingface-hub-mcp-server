---
name: huggingface-hub-guide
description: Chain hfhub_* tools to check a license across a model's lineage, choose a weight file within a size limit, find derivatives, pin or compare revisions, audit which files run code on load, quote a dataset's row counts, or plan a copy of a Space and its cost. Use when an answer about a Hugging Face repository depends on more than one revision, file, or linked repository, when a repository is gated, or before reporting that nothing matches.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.2"
---

## Scope

Use the Hub to establish what a public model, dataset, or Space holds and what its author says about it. Files, sizes, hashes, and commits are observed. Licenses, base models, newer versions, training datasets, papers, languages, and benchmark scores are declared, so attribute any conclusion that rests on them. The tools need no key. They do not run models or query dataset rows. For a dataset's configurations, splits, and row counts, set `dataset_structure` on `hfhub_get_repo`, and name a configuration in `config` for its columns. For a gated dataset, or one that `notice` says could not be read, look for the author's own `dataset_info` in section 0 of the card. That section can be very large: read it in parts with `hfhub_read_file`, starting at its `offset`.

## Identifiers

| Needed identity | Where to obtain it |
|:--|:--|
| A repository's current ID | The `repo_id` that `hfhub_get_repo` returns. A card can still name a parent by a former ID. |
| A fixed version | `commit` from the record or from a card or file read, or a ref's `commit` from `hfhub_list_refs` |
| A file behind a Hub link | Split `huggingface.co/datasets/{repo_id}/blob/{revision}/{path}` into its parts. A link without `datasets/` or `spaces/` names a model. |

## Gates

1. **Pin a commit before citing anything.** Pass one full commit hash as `revision` to every card, file, and listing read. A branch can be named like a release and still move. The record describes only the head of main, so its license, tags, sizes, and scan do not cover an older revision. For that one, read section 0 of the card and the license file at its commit.
2. **Read the terms before clearing a license, at every step of the lineage.** Compare `licenses`, `license_name`, and the card with the license file at the pinned commit, since `license_link` can lead to main instead. If they disagree, report each statement and leave the conflict open. Several values in `licenses` do not say whether they are alternatives or cover different parts, so look in the card. With no declared license and no license text, report that no permission was found. Then follow `base_models` upward and repeat: a quantized copy can declare `apache-2.0` while its base model allows research use only. When `unlisted_card_keys` names `base_model`, the card declares parents the Hub did not link, so take the full list from section 0.
3. **Search every spelling an author could have typed.** `trained_on_dataset`, `uses_model`, and `uses_dataset` match the link as the author wrote it: search the current ID, former IDs, and the bare name, then merge the rows. Rows from one spelling do not show that the others are empty. A moved dataset's links can sit under its former ID only. Of a Space's card the Hub links only the first 200 models and 200 datasets, so no spelling finds a Space that lists the repository after those. `base_model` resolves a former ID itself, unless `notice` says it could not be checked. A model that moved to another account can keep older links under its former ID alone, in no count of the current one: list those with `base_model:{former ID}` in `tags`. Check the rows of `base_model` against the parent's `derived_model_counts`: if those are above zero and the search is empty, another filter is at fault. Leave out `base_model_relation` when the list must be complete, because a fine-tuned model can be labeled `quantized`. A language can be tagged under two codes (`zh` and `zho`), rarely both, so search each and merge. A regional form such as `zh-CN` is a free tag that holds only what was tagged that way.
4. **Answer a size question with the field that measures it.** `folder_bytes` covers one revision but counts the weights again for each format published. `stored_bytes_all_revisions` includes history and is never a download size. Choose a GGUF file by its own `size_bytes`, since each quantization is a complete model. `gguf.file_parameter_count` counts one file, which can be an adapter, so it is not the model's size. Files numbered like `00001-of-00004` are parts of one set, so add them.
5. **Check formats even when the scan is clean.** `flagged_files` can be empty beside pickle weights, which can run code when loaded. Treat `.pt`, `.pth`, `.ckpt`, `.pkl`, and PyTorch `.bin` files as pickle. Other tools use `.bin` too: `openvino_model.bin` belongs to the `.xml` beside it. A `custom_code` tag, or `auto_map` in `config.json`, points to Python files that a loader can import, whatever the weight format.
6. **Say what a gated repository withheld.** Its README is the only file these tools can read. A LICENSE file in the listing stays unread, the weights have no `sha256` (their `git_oid` compares revisions but does not verify a download), and branches and tags cannot be listed, so take the commit from the record. Look for the terms in section 0 of the card, often under `extra_gated_prompt`. Approval belongs to a person's huggingface.co account, and no token given to this server opens gated files.
7. **Test an empty search before reporting absence.** Read `notice` first: it gives the current spelling of a wrong `author` or linked ID, to search again with. Otherwise the result shows only that no public repository carries those exact tags and ID words, and for `uses_model` and `uses_dataset` not even that (gate 3). A tag filter also drops every repository whose author left that tag out. Check `appliedFilters`, retry with the one filter that matters most, and state the filters in the answer. A ranking has the same limit: "most downloaded" means among the rows the filters matched.
8. **Follow `newer_version` before recommending a model.** Open the named ID with `hfhub_get_repo`, which may name another. Search rows do not show it.
9. **Compare scores only like for like.** Same benchmark and task, then the setup in `notes` and who reported each, since anyone can submit one by pull request. Find benchmarks with `hfhub_search_datasets` and `tags: ["benchmark:official"]`. A task ID is in the dataset's `eval.yaml`, which cannot be read on a gated dataset, or in `task` of a model's `evaluation_results`.
10. **Read a provider list as a current listing.** `inference_providers` and `live_providers` change without a new commit, so a pinned commit does not fix them, and an `inference_provider` search can lag behind them. An empty list says nothing about running the model yourself.

11. **Quote a row count with what it leaves out.** `row_count` covers only the configurations the dataset viewer has counted, and while `partial` is true it can cover a part of those. Give `estimated_row_count` as an estimate, and name the failed and pending configurations. The counts belong to the viewer's `revision`, which can trail the record's `commit`. `size_category` is a bucket, so use it for filtering and not as a count.

## Core chain

Resolve or find the repository → pin its commit → read what the author declares → check it against the files at that commit → follow the lineage when license or origin matters → report the repository ID, the commit, and which facts are declared.

## Workflows

**Go from a paper to one file.** Search models by `arxiv_id`, adding `author` to separate the original checkpoints from conversions that carry the same paper tag. Search `base_model` with the `gguf` tag for conversions of the chosen checkpoint. List a candidate's files at its commit and pick one by size. Walk `base_models` back to the original for licenses and attribution, and record the file's path, `sha256`, and commit.

**Compare two revisions.** Take both commits from `hfhub_list_refs`. List the same folder at each, following every page, and match entries by `path`: equal `git_oid` means unchanged. Compare folders first and open only those that differ. A different ID shows that the content changed, not how, so read both versions of a text file. A file moved into LFS gets a new ID with the same bytes. Read the changelog in the later card for the author's reason, and open any notice it links to.

**Approve files for a build.** Read the record with `security_scan` on, list the whole tree at its commit with last commits, following every page, and sort the weight files by gate 5. `last_commit` is the commit that added a file only if nothing changed the file afterward. An older commit needs its own listing, and the scan does not cover it. Approve named paths with their hashes at one full commit.

**Plan a copy of a Space.** Take the SDK version, entry file, hardware, and linked models from the record, with `full_lists` when `models_count` is present, then read the entry file and `requirements.txt` at its commit. An open version range there can install newer packages than the running Space uses. A Docker Space is built from its `Dockerfile`, so read that in place of an entry file. Check the entry file for models the record does not link. `hardware` is the current setting, not a stated minimum. Its running cost is `usd_per_minute` for each replica while the Space is up, which is all the time when `sleep_after_seconds` is null, and a price of 0 does not make the copy free to create. Open each model's record for its own license.
