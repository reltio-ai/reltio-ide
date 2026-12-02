# Analyse Match Rules — user guide

Analyse Match Rules (also called **Match Lab**) shows you how the match rules of one entity type are behaving on your real tenant data, so you can decide which rules need attention.

This guide is for first-time users. It explains what the tool is for, how to run it, and what every column on the screen means.

---

## 1. What it is for

In Reltio, **match rules** decide which profiles might be duplicates of each other. Some rules merge profiles automatically. Others only flag them as **potential matches**, which a data steward then has to review by hand.

When a rule flags too many profiles, the review queue grows and much of it is noise. Analyse Match Rules helps you find out:

- **Which rules create the most review work**: how many profiles each rule flags.
- **Why the rule matched them**: real sample pairs, side by side, with each attribute compared.
- **Whether rules are doing the same job**: how many profiles two rules both flag.
- **How a rule could be tightened**: suggested attributes to add, with the expected effect.

### What it does not do

- It **never changes your tenant**. Nothing is applied, merged or rejected from this screen.
- It does **not** change your match rule configuration. Suggested changes are only proposals; make rule changes through the normal configuration flow and review them before applying.
- It does **not** analyse **automatic** rules, because those merge directly without review.
- It does **not** analyse ML (FERN) rules in the comparison and suggestion parts.

---

## 2. How to use it, step by step

Follow these steps the first time. Next time you can usually start at step 5.

### Step 1: Open your workspace folder

In Cursor or VS Code, choose **File → Open Folder** and open the folder that holds your Reltio configuration. If you are asked whether you trust the authors of the files in the folder, choose **Trust**. Without trust, Reltio cannot sign in or call the tenant.

### Step 2: Open the Reltio IDE panel

Click the **Reltio** icon in the activity bar on the left. The **Reltio IDE** panel opens. If you do not see the icon, check that the **Reltio IDE** extension is installed and enabled.

### Step 3: Connect to your environment

- **First time in this folder:** click **Connect your Reltio Tenant** in the panel (or click the rocket icon at the top of the panel). The setup wizard asks for your Reltio host, for example `prod-usg.reltio.com`.
- **Environment already listed:** it appears in the tree with a globe icon, for example **prod-usg.reltio.com**.

### Step 4: Sign in or give a token

Right-click the environment (for example **prod-usg.reltio.com**) and choose one of these:

- **Login with Browser**: sign in through your browser with your usual Reltio account. This is the easiest option. If you were signed in before and the session expired, the option is **Re-Login with Browser**.
- **Provide Token**: paste a Reltio access token if your team gives you one. The token must have read access to the tenant.

When you are signed in, the status bar at the bottom shows something like **Reltio: 1 env, 1 tenant**.

### Step 5: Add the tenant and get its configuration

1. If your tenant is not listed under the environment yet, right-click the environment and choose **Add Tenant**, then pick your tenant ID (for example `16KZuUKjWAraGx5`).
2. Right-click the tenant and choose **Get Configuration**. This downloads the tenant's configuration, so that **Entity Types**, **Relation Types** and the rest appear under the tenant.

Analyse Match Rules does not download the configuration itself. If you skip this step, it tells you the configuration is missing.

### Step 6: Run Analyse Match Rules

1. Expand the tenant, then **Entity Types**.
2. Right-click the entity type you want to check, for example **Organization** or **Contact**. You can also right-click its **Match Groups** section.
3. Choose **Analyse Match Rules**.

Pick a concrete entity type. Types marked *abstract* are templates and usually have no profiles of their own.

### Step 7: Wait for the analysis

A loading screen opens in the middle of the editor with the Reltio logo and the text **Analysing match rules for the entity: Organization**. Large tenants can take some time, often a minute or more. When the analysis finishes, the results replace the loading screen.

Before analysing, the tool checks that matching on the tenant is idle. If Reltio is still rebuilding matches, it waits and then stops with a message, because the numbers would not be reliable.

### Step 8: Read the results

1. Look at the main table (see section 3). Start with the rule that has the highest **Profiles with potential matches**, because that is where most review work comes from.
2. Read its **Lab notes** for a quick summary of what looks wrong.
3. Check the overlap columns to see whether another rule finds the same profiles.
4. Click **View analysis** to see real sampled pairs and which attributes agree or differ (see section 4).
5. Click **View changes** to see proposed ways to tighten the rule (see section 5).
6. To share or filter the results, open the Excel file saved in the tenant's `match-lab/` folder (see section 6).

### While it runs

- You can switch to other tabs or files and come back. The analysis keeps running in the background, and a small spinner in the bottom status bar shows it is still working.
- If you close the tab, the results open again on their own when the analysis finishes.
- **Do not reload the window or quit Cursor**. That stops the analysis.
- Run **one entity type at a time**. Two runs share the same panel and replace each other's screen.

### If the run stops

The loading screen changes to **Analyse Match Rules stopped** and shows the reason, for example an expired sign-in or matching that is still busy. Fix the cause and run it again.

---

## 3. The results screen

### The information note at the top

A blue note may appear above the table, for example:

> Not shown: ContactExactEmail, SFContactId — automatic rules merge matches directly without review, so Analyse Match Rules leaves them out.

It lists rules that are **not** in the table and why. Click **✕** on the right of the note to hide it while the panel is open.

### The main table

There is one row per match rule that leaves potential matches for review. If a rule overlaps with several other rules, its row is split into one line per overlapping rule.

| Column | What it means |
|---|---|
| **Match rule URI** | The rule's short name as defined in the configuration (the last part of its URI), for example `ExactFirstAndLastName`. Stays visible when you scroll sideways. |
| **Match rule label** | The rule's display label from the configuration, for example *Exact First And Last Name*. |
| **Attributes in match rule** | The attributes the rule compares, shown as chips separated by commas. A chip marked *(not mapped)* and outlined in orange is used by the rule but missing from the attribute mapping list, so the rule may not be able to use it. |
| **Scope of match rule** | Where the rule is used. **INTERNAL** means it matches profiles that are already in the tenant. **ALL** means it is used both inside the tenant and for matching incoming external data. |
| **Profiles with potential matches** | How many profiles in the whole tenant have **at least one** potential match from this rule. This counts profiles, not pairs. **error** means the count failed; read it as *unknown*, never as zero. |
| **Lab notes** | Plain-language observations about the rule, for example "Name is different in more than 20% of the sample pairs", which attributes usually differ in matched pairs, and how the rule compares values (exact, fuzzy, by sound, nicknames). |
| **Overlapping match rules** | Another rule that flags some of the same profiles. Shows **No overlap** if none. |
| **Overlapping profiles** | How many profiles have potential matches from **both** this rule and the overlapping rule. |
| **Reason for overlapping profiles** | A sentence explaining the overlap in percentages, for example "100% of Rule2's potential matches (117 of 117) also match on Rule4." |
| **Match rule analysis** | Click **View analysis** to see the sampled pairs for this rule (see section 4). Shows how many pairs were sampled. |
| **Suggested changes** | Click **View changes** to see proposed ways to tighten the rule (see section 5). Shows how many real suggestions there are, or **No suggestion**. |

### Understanding overlap

Two rules overlap when the same profile has a potential match from both. This can mean either:

- **Same pair, both rules**: rule A and rule B both flag profile X with profile Y. The rules are doing duplicate work, and a reviewer sees the same likely duplicate more than once.
- **Same profile, different partners**: rule A matches X with Y, and rule B matches X with Z. X still counts as overlapping.

How to read it:

- **Close to 100% for one rule**: everything that rule finds is already found by the other rule. Retiring it would not remove any profile from review.
- **High on both sides**: the two rules largely find the same profiles, so tightening only one of them changes little.
- **High overlap does not mean the matches are correct.** Two rules can agree on a wrong pair.

---

## 4. Match rule analysis (View analysis)

The popup is titled **Analysis — *rule name***. It lists real pairs of profiles that the rule flagged, sampled from your tenant (up to about 40 profiles per rule). **A** and **B** are the two profiles in each pair.

| Column | What it means |
|---|---|
| **Profile A**, **Profile B** | The two profiles in the pair. Click one to open it in Reltio Hub (you must be signed in to Hub). These stay visible when you scroll sideways. |
| **Why they matched** | The comparison the rule used and its result, for example *OrganizationNamesComparator (values differ)*. |
| **Also matched by** | Other rules that also flag this pair. Empty if only this rule found it. |
| **FERN score**, **FERN confidence** | Only shown when the entity type has ML (FERN) rules. The model's score and confidence for the pair. |
| ***Attribute* · A** | The value of that attribute on profile A. Several values are separated by `\|`. |
| ***Attribute* · B** | The value of that attribute on profile B. |
| ***Attribute* · compare** | Whether the two values agree: **equal**, **differ**, **A only** (only A has a value) or **B only** (only B has a value). Empty means neither profile has a value. |
| **Crosswalks · A**, **Crosswalks · B** | The source systems each profile came from, for example `Salesforce:001j…`. |
| **Both URIs** | The two profile IDs together, for example `entities/0KdPUqN \| entities/0Uy9Esd`, handy for searching. |

Tips:

- Attribute columns are grouped and lightly shaded in alternating bands so you can tell which A, B and compare columns belong together.
- Long values are cut short. Click a cell to expand it, and click again to collapse it.
- Look for attributes that are **differ** in most pairs but are **not** in the rule. Those pairs are often not real duplicates, and the attribute is a good candidate to add to the rule.

---

## 5. Suggested changes (View changes)

The popup is titled **Suggested changes — *rule name***. Each row proposes one way to make the rule stricter, usually by adding one or two attributes. Suggestions are projected from the sampled pairs; **nothing is applied from here**.

| Column | What it means |
|---|---|
| **Attributes** | The attributes the rule compares today. |
| **Fill rate** | For each attribute the suggestion would add, the share of profiles in the whole tenant that have a value, for example *Number: 86% (382,811 of 446,698 profiles)*. A rule cannot match on empty data, so a low fill rate means the change would also hide real duplicates. |
| **Uniqueness** | For each added attribute, the share of profiles whose value is unique, for example *Number: 59% of profiles unique*. Higher uniqueness means the attribute is better at telling profiles apart. |
| **Why this helps** | A plain-language explanation of the fill rate and uniqueness, so you can judge whether the attribute is worth adding. |
| **Suggested change** | The proposed change, for example **Add exact Number**. |
| **Expected impact** | How much the rule's potential matches would drop, for example "If you add Number to Rule1, potential matches would drop by about 46%." This is an estimate from the sample, not a rerun of matching. |

### When there is no suggestion

The button says **No suggestion** and the row says why, for example:

- **No change suggested — the rule looks healthy on this sample**: no attribute passed the checks. It can also mean the sample did not contain enough evidence, so check the analysis yourself.
- **No change suggested — the rule produces no potential matches**: there is nothing to reduce.
- **No suggestion — too few sampled pairs**: not enough pairs to judge.

Suggested changes look at **one rule at a time**. They do not use overlap, so a rule that is fully covered by another rule will not get a "retire this rule" suggestion. Use the overlap columns for that.

---

## 6. Where the results are saved

Each run saves its results in the tenant folder, under `match-lab/`:

| File | Contents |
|---|---|
| `<EntityType>.json` | The full results, used by the panel. |
| `<EntityType>.xlsx` | The same results as an Excel workbook, for sharing or filtering. |

Running the analysis again for the same entity type **replaces** these files. Copy them elsewhere first if you want to keep an older run.

The Excel workbook has one sheet per area:

| Sheet | What it holds |
|---|---|
| **Rule Activity** | One row per rule, like the main table. |
| **Rule Overlap** | Every pair of rules (Match rule URI and Overlapping match rule) with profiles on rule A, on rule B, overlapping profiles, the share of each, and the reason for overlapping profiles. |
| **By Profile** | Every sampled pair listed twice, once from each side, so you can filter by one profile and see all its partners. |
| **Rules** | All sampled pairs with the A, B and compare columns, as in View analysis. |
| **Suggested Changes** | All suggestions, with the same columns as View changes plus the Match rule URI. |

The Excel column names are the same as in the panel (for example Match rule URI, Attributes in match rule, Why they matched, Why this helps, Expected impact).

---

## 7. Frequently asked questions

**Does running it change anything in my tenant?**
No. It only reads data and writes the result files in your workspace.

**It says "Provide Token" or "The session … was rejected (HTTP 401)".**
Your sign-in is missing or has expired. Right-click the environment and choose **Re-Login with Browser** (or **Provide Token** with a fresh token), then run Analyse Match Rules again.

**Why is a rule missing from the table?**
It is an automatic rule (listed in the blue note) or an ML (FERN) rule. Entity types with only automatic rules show a message instead of a table.

**Why do the numbers change between runs?**
The counts come from the live tenant, and the pairs are a fresh sample each time. Data loads, merges and reviews between runs change the results.

**Some entity types are marked *abstract*. Can I analyse them?**
Abstract entity types are templates that other types inherit from. They usually have no profiles of their own, so there is nothing to analyse. Run it on the concrete types instead.

**The loading screen does not appear.**
Reload the window (Command Palette, then **Developer: Reload Window**) and run it again. Check whether an **Analyse Match Rules** tab opened in another editor split.
