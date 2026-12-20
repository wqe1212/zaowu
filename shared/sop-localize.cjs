'use strict';
/**
 * 官方内置模板的英文覆盖层。
 *
 * 设计原则：
 * - 只覆盖 display 文案（模板名/分类/说明、输入标签与选项、节点标题、输出字段标签、连线标签）。
 * - 默认演示模板 emotion-short-30s 额外覆盖 systemPrompt，保证英文模式下 Demo 的模型输出也是英文。
 * - 不修改 workflows/*.sop.json 原文，只在加载副本上按界面语言套用，中文体验零回归。
 * - 用户自建模板或未知 id 原样返回。
 */

const EN_TEMPLATES = {
  'emotion-short-30s': {
    meta: {
      name: 'Emotion Short · 30s Three-Act Template',
      category: 'Short Film',
      description: 'A universal 30-second three-act structure: everyday detail opening -> emotional turn -> warm, restrained ending. Works with local Ollama out of the box; without a video model it degrades explicitly to script, shot list, subtitles and placeholder frames, never pretending to be a finished film.',
    },
    inputs: {
      topic: {
        label: 'Short film topic',
        placeholder: 'e.g. coming home late and finding a light left on',
        defaultValue: 'A small story about waiting and answering',
      },
      audience: {
        label: 'Target audience',
        placeholder: 'e.g. young commuters on their way to work',
        defaultValue: 'General short-video audience',
      },
      durationSec: {
        label: 'Target duration',
        options: ['30 seconds (6 shots)', '60 seconds (10 shots)', '15 seconds (4 shots)'],
        defaultValue: '30 seconds (6 shots)',
      },
      tone: {
        label: 'Emotional tone',
        options: ['Restrained warmth', 'Bright and light', 'Quiet and healing'],
        defaultValue: 'Restrained warmth',
      },
      extraNote: {
        label: 'Visual taboos or extra requirements',
        placeholder: 'e.g. no preachy voice-over, keep the texture of real life',
        defaultValue: 'Avoid slogans and preachy narration; let everyday objects carry the emotion',
      },
    },
    nodes: {
      n1_brief: {
        title: '01 Creative Brief',
        systemPrompt: 'Summarize the user-provided topic, audience, duration, emotional tone and taboos into a structured creative brief. Use only the information the user provided; do not invent names, brands or real events.',
        outputSchema: {
          coreMessage: 'One-sentence core message',
          tone: 'Visual emotional tone',
        },
      },
      n2_beat: {
        title: '02 Three-Act Beat Skeleton',
        systemPrompt: 'Turn the creative brief into a universal three-act emotional skeleton: Act 1 builds recognition with an everyday detail, Act 2 creates an emotional turn through one visible small action, Act 3 closes with a restrained action and one line of white-space copy. Output the core emotional prop and the beat-by-beat rhythm. Do not reference any real film or ad title.',
        outputSchema: {
          propAnchor: 'Core emotional prop',
          beatSheet: 'Beat list',
        },
      },
      n3_director: {
        title: '03 Three-Act Script & Closing Line',
        systemPrompt: 'You are a restrained, observant short-film director. Based on the creative brief and the three-act skeleton, write a three-act short-film script that fits the target duration: Act 1 establishes ordinary daily life, Act 2 creates a subtle displacement through a silent action, Act 3 closes the emotional loop with one restrained gesture and a final line of white-space copy. No shouted slogans, preachy subtitles or fake sentimentality. Do not reference real works, real people or brands.',
        outputSchema: {
          title: 'Film title',
          acts: 'Three-act synopsis',
          endingLine: 'Closing white-space line',
        },
      },
      n3b_review: {
        title: '04 Script Review Gate',
        roleLabel: 'Editorial review',
        systemPrompt: 'Review the three-act script outline and the closing line before image generation and voice-over. If not satisfied, send it back to "03 Three-Act Script & Closing Line" with concrete revision notes. The review record is written to the local review ledger.',
        outputSchema: {
          title: 'Approved title',
          acts: 'Approved three-act synopsis',
          endingLine: 'Approved closing line',
        },
      },
      n4_visual: {
        title: '05 Key Visuals & Placeholders',
        systemPrompt: 'Create a consistent visual definition for the main character and the emotional prop, and provide key-frame prompts. If no image model is available, explicitly produce local placeholder images and a prompt list instead of pretending that final frames were generated.',
        outputSchema: {
          characterBible: 'Character consistency sheet',
          visualPrompts: 'Key-frame prompt list',
        },
      },
      n5_storyboard: {
        title: '06 Shot List & Subtitle Draft',
        systemPrompt: 'Break the director script into a shot-by-shot list: for each shot output framing, duration (seconds), camera movement, image prompt, ambient sound, and a non-empty concise spoken voice-over line (narration, 8-18 words per shot; final shot closes with the ending line), then produce a WebVTT subtitle draft. Keep the total duration aligned with the target. When no video model is available, still produce the full shot list and subtitles for manual shooting or a later video model.',
        outputSchema: {
          shots: 'Shot card array',
          vttText: 'WebVTT subtitle text',
        },
      },
      n6_voice: {
        title: '07 Voice-Over & Subtitle Track',
        systemPrompt: 'Turn the storyboard narration into natural spoken phrasing and a timeline. Use a calm, non-sentimental delivery by default and output audio segments plus a standard WebVTT subtitle track. If TTS is not configured, output the subtitle track only and mark "voice-over not generated" explicitly; never skip silently.',
        outputSchema: {
          voiceTracks: 'Audio segment list',
          vttText: 'WebVTT subtitle text',
        },
      },
      n7_deliver: {
        title: '08 Local Preview & Delivery Manifest',
        systemPrompt: 'Use local FFmpeg to assemble visuals or animated preview segments by shot duration, mix in the voice-over and gentle ambience, and output a playable preview MP4 plus a delivery manifest. Without a video model, frames come from local placeholders and the result must be explicitly marked "storyboard preview placeholder", never presented as a finished film. Keep the script, shot list and subtitles for later replacement.',
        outputSchema: {
          mp4Path: 'Preview MP4 path',
          callSheetPath: 'Call sheet (HTML) path',
          deliveryMode: 'Delivery mode (finished film / storyboard preview)',
        },
      },
    },
    edges: {
      e1: 'Creative brief',
      e2: 'Three-act skeleton',
      e3: 'Script to review',
      e_reject_script: 'Send back to rewrite',
      e4: 'Character direction',
      e5: 'Character lock',
      e_reject_storyboard: 'Send back to re-plan',
      e6: 'Storyboard dialogue',
      e7: 'Audio & subtitles',
    },
  },

  'brand-story-launch': {
    meta: {
      name: 'Brand Story & Product Launch · Starter SOP',
      category: 'Brand',
      description: 'For brands and teams: start from product values and a reference brief, distill a memorable idea and a three-act script, pass a human review gate (with send-back), then move into visual direction, shot breakdown and final composition.',
    },
    inputs: {
      brandName: {
        label: 'Brand name and product positioning',
        placeholder: 'Brand name and core product positioning',
        defaultValue: 'Lightform Studio · Everyday carry objects',
      },
      coreValue: {
        label: 'The one line the audience should remember',
        placeholder: 'The core value proposition you want the audience to remember',
        defaultValue: 'Bringing quiet, lasting companionship into every corner of daily life',
      },
      dataSource: {
        label: 'Reference material or brand brief (optional URL or local file)',
        placeholder: 'Leave empty to create directly from the brand positioning',
      },
      tone: {
        label: 'Visual and narrative tone',
        options: ['Restrained natural light · cinematic documentary', 'Bright rhythm · modern city life', 'Eastern aesthetics · negative space and material close-ups'],
        defaultValue: 'Restrained natural light · cinematic documentary',
      },
    },
    nodes: {
      n1_brief: {
        title: '01 Brand Brief Breakdown',
        outputSchema: {
          brandKeyword: 'Core memory word',
          visualMood: 'Visual tone keywords',
        },
      },
      n2_research: {
        title: '02 Material & Competitor Mining',
        outputSchema: {
          rawSummary: 'Source material (parsed text)',
        },
      },
      n3_narrative: {
        title: '03 Three-Act Brand Narrative',
        outputSchema: {
          title: 'Film title',
          acts: 'Three-act synopsis',
          sloganLine: 'Closing slogan subtitle',
        },
      },
      n3b_script_review: {
        title: '04 Script Review Gate',
        roleLabel: "Brand Director Review",
        outputSchema: {
          title: 'Approved title',
          acts: 'Approved three-act synopsis',
          sloganLine: 'Approved slogan',
        },
      },
      n4_look: {
        title: '05 Mood Board & Key Visual',
        outputSchema: {
          styleBible: 'Consistent photography style',
          keyVisualPrompt: 'Key visual prompt',
        },
      },
      n5_shots: {
        title: '06 Brand Shot List & Camera Prompts',
        outputSchema: {
          shots: '6-shot brand storyboard',
        },
      },
      n6_compose: {
        title: '07 Voice-Over, Subtitles & Delivery',
        outputSchema: {
          vttText: 'WebVTT subtitle draft',
          mp4Path: 'Final MP4 path',
        },
      },
    },
    edges: {
      e1: 'Tone parameters',
      e2: 'Life anchor',
      e3: 'Script to review',
      e_reject_script: 'Send back to rewrite',
      e4: 'Final script',
      e5: 'Unified lighting',
      e6: 'Storyboard ready',
    },
  },

  'campaign-review': {
    meta: {
      name: 'Campaign Performance Review & Next Test Plan · Report SOP',
      category: 'Campaign Review',
      description: 'A text-only analysis report workflow (no video): reads campaign CSV data and an optional batch asset manifest, produces full-table statistics, winner/loser attribution and a next-round test plan table, with a human review gate.',
    },
    inputs: {
      dataSource: {
        label: 'Campaign data table (CSV)',
        placeholder: 'Select an exported campaign CSV (impressions, clicks, completions, spend, conversions, etc.)',
      },
      campaignGoal: {
        label: 'Campaign goal and key metrics',
        placeholder: 'e.g. control acquisition cost, lift 3-second completion rate, find scalable asset combinations',
        defaultValue: 'Improve click-through conversion and identify high-retention asset combinations',
      },
      manifestFile: {
        label: 'Batch asset manifest (optional CSV)',
        placeholder: 'Optional: select the manifest.csv exported by the batch queue to link hooks and selling points',
      },
    },
    nodes: {
      n1_ingest_stats: {
        title: '01 Ingest Data & Full-Table Stats',
        roleLabel: "Data Analyst",
        outputSchema: {
          headers: 'Table column list',
          recordCount: 'Sample count',
          calibrationNotes: 'Full-table statistics & metric summary',
          rows: 'Sample data rows',
        },
      },
      n2_attribution: {
        title: '02 Winner/Loser Attribution',
        roleLabel: "Campaign Strategist",
        outputSchema: {
          summaryMetrics: 'Key metrics overview',
          winningCombinations: 'High-performing combinations',
          losingCombinations: 'Underperforming combinations',
          attributionReport: 'Attribution analysis',
        },
      },
      n3_next_plan: {
        title: '03 Next-Round Test Plan',
        roleLabel: "Marketing Director's Assistant",
        outputSchema: {
          keepList: 'Recommended scale-up list',
          dropList: 'Recommended pause list',
          newTestMatrixMarkdown: 'Next-round test plan (Markdown table)',
          executiveReport: 'Full review report',
        },
      },
      n4_review: {
        title: '04 Final Report Review',
        roleLabel: "Marketing Director Review",
        outputSchema: {
          executiveReport: 'Final review report',
          newTestMatrixMarkdown: 'Final test plan',
        },
      },
    },
    edges: {
      e1: 'Full-table stats',
      e2: 'Attribution findings',
      e3: 'Plan to review',
      e_reject_attribution: 'Send back to redo',
    },
  },

  'direct-assets-to-film': {
    meta: {
      name: 'Team Assets Direct to Film · Script / Images / Ad Data',
      category: 'Direct to Film',
      description: 'For experienced directors and editors who already have a script, shot photos or past ad performance data: import assets, get a storyboard proofread and a human review gate (with send-back), then assemble visuals, voice-over, subtitles and a 1080P film.',
    },
    inputs: {
      projectTitle: {
        label: 'Film title',
        placeholder: 'Title or iteration label for this film',
        defaultValue: 'Everyday Product Test · Direct to Film',
      },
      scriptText: {
        label: 'Existing script or storyboard lines (one shot per line; leave empty to let AI fill in)',
        placeholder: 'Paste existing storyboard lines, one shot per line',
        defaultValue: 'I used to think the traditional way was slow and fussy, and every prep session drained my energy.\nThen I switched to this lighter, smoother approach, and the whole experience finally felt calm.\nKeep the saved time for the moments that actually matter.',
      },
      assetFolder: {
        label: 'Photo / storyboard image folder (optional, matched to shots by file name order)',
        placeholder: 'Choose a folder of images or video clips; leave empty to generate storyboard frames',
      },
      adMetricsFile: {
        label: 'Past ad performance data (optional CSV/JSON, used to calibrate the first 3 seconds)',
        placeholder: 'Optional: import a table with completion rate, 3-second drop-off and conversion rate',
      },
      ratio: {
        label: 'Output aspect ratio',
        options: ['16:9 landscape HD (1920x1080)', '9:16 vertical short video (1080x1920)'],
        defaultValue: '16:9 landscape HD (1920x1080)',
      },
    },
    nodes: {
      n1_assets: {
        title: '01 Team Asset Inventory',
        roleLabel: "Production Coordinator",
        outputSchema: {
          parsedLines: 'Parsed storyboard lines',
          assetSummary: 'Local asset inventory',
        },
      },
      n2_metrics: {
        title: '02 Ad Data Calibration',
        roleLabel: "Ad Data Calibration",
        outputSchema: {
          calibrationNotes: 'Campaign review & hook upgrade advice',
          painPoints: 'High drop-off pain points',
        },
      },
      n3_polish: {
        title: '03 Direct & Shot-by-Shot Final Cut',
        roleLabel: "Writer-Director",
        outputSchema: {
          title: 'Final film title',
          shots: 'Final shot list',
        },
      },
      n3b_script_review: {
        title: '04 Storyboard Script Review',
        roleLabel: "Director Review",
        outputSchema: {
          title: 'Approved film title',
          shots: 'Approved storyboard list',
        },
      },
      n4_visuals: {
        title: '05 Visual Assembly & Fill',
        roleLabel: "Visual Asset Assembly",
        outputSchema: {
          visualFrames: 'Visual file path per shot',
        },
      },
      n5_voice: {
        title: '06 Voice-Over & Subtitle Alignment',
        roleLabel: "Voice & Subtitles",
        outputSchema: {
          voiceTracks: 'Audio file list per shot',
          vttText: 'WebVTT subtitle text',
        },
      },
      n6_render: {
        title: '07 1080P Render & Export',
        roleLabel: "Post-production Compositor",
        outputSchema: {
          mp4Path: 'Final MP4 local path',
          callSheetPath: 'Call sheet path',
        },
      },
    },
    edges: {
      e1: 'Existing draft',
      e2: 'Data advice',
      e3: 'Script to review',
      e_reject_script: 'Send back to re-edit',
      e4: 'Final storyboard',
      e5: 'Final dialogue',
      e6: 'Visual stream',
      e7: 'Voice & subtitles',
    },
  },

  'ecommerce-ad-variants': {
    meta: {
      name: 'E-commerce Ad Variants · Multi-Hook Batch SOP',
      category: 'E-commerce',
      description: 'For batch e-commerce ad production: generate differentiated scripts and vertical videos from product name, selling points, audience, platform and five standard first-3-second hook types, with a batch queue for one-click multi-version output.',
    },
    inputs: {
      productName: {
        label: 'Product name',
        placeholder: 'Product name to promote',
      },
      sellingPoints: {
        label: 'Core selling points',
        placeholder: 'List 2 to 4 visually demonstrable selling points, one per line',
      },
      audience: {
        label: 'Target audience',
        placeholder: 'Audience traits and typical usage scenarios',
      },
      platform: {
        label: 'Ad platform',
        options: ['Douyin feed', 'Xiaohongshu', 'WeChat Channels', 'Kuaishou', 'General e-commerce'],
        defaultValue: 'Douyin feed',
      },
      ratio: {
        label: 'Output aspect ratio',
        options: ['9:16 vertical ad (1080x1920)', '16:9 landscape (1920x1080)', '1:1 square feed (1080x1080)'],
        defaultValue: '9:16 vertical ad (1080x1920)',
      },
      durationSec: {
        label: 'Target duration',
        options: ['15 seconds', '30 seconds'],
        defaultValue: '15 seconds',
      },
      hookType: {
        label: 'Hook type',
        options: ['Pain-point question', 'Contrast', 'Data shock', 'Scene immersion', 'Direct demo'],
        defaultValue: 'Pain-point question',
      },
      productImage: {
        label: 'Product reference image (optional local image)',
        placeholder: 'Choose a white-background or real product photo to keep appearance consistent',
      },
    },
    nodes: {
      n1_angle: {
        title: '01 Selling Points & Audience',
        roleLabel: "Ad Strategist",
        outputSchema: {
          coreAngles: 'Ranked conversion selling points',
          audiencePain: 'Core audience pain points',
          visualBrief: 'Product visual spec',
        },
      },
      n2_hook: {
        title: '02 First-3-Second Hook',
        roleLabel: "Hook Copywriter",
        outputSchema: {
          openingHook: 'Opening voice-over (first 3s)',
          hookVisual: 'Opening frame description (first 3s)',
        },
      },
      n3_script: {
        title: '03 Ad Script & Shot List',
        roleLabel: "Short-video Director",
        outputSchema: {
          title: 'Asset version title',
          shots: 'Shot-by-shot ad storyboard',
          ctaLine: 'Closing call to action',
        },
      },
      n3b_review: {
        title: '04 Script Review Gate',
        roleLabel: "Ad Review Supervisor",
        outputSchema: {
          title: 'Approved title',
          shots: 'Approved storyboard',
          ctaLine: 'Approved call to action',
        },
      },
      n4_visuals: {
        title: '05 Product Visuals (with reference)',
        roleLabel: "Visual Designer",
        outputSchema: {
          visualFrames: 'Product image list per shot',
          shotAssets: 'Asset record per shot',
        },
      },
      n5_voice: {
        title: '06 Voice-Over & Subtitle Alignment',
        roleLabel: "Voice & Subtitles",
        outputSchema: {
          voiceTracks: 'Voice track per shot',
          vttText: 'WebVTT subtitle text',
        },
      },
      n6_compose: {
        title: '07 Composition & Export',
        roleLabel: "Post-production Compositor",
        outputSchema: {
          mp4Path: 'Ad MP4 path',
          callSheetPath: 'Storyboard manifest path',
        },
      },
    },
    edges: {
      e1: 'Audience & selling point',
      e2: '3-second hook',
      e3: 'Script to review',
      e_reject_script: 'Send back to rewrite',
      e4: 'Final visuals',
      e5: 'Final voice-over',
      e6: 'Visual assets',
      e7: 'Audio & subtitles',
    },
  },

  'ecommerce-data-script': {
    meta: {
      name: 'E-commerce Pain-Point Data Film · Starter SOP',
      category: 'E-commerce',
      description: 'A data-driven e-commerce workflow: read real pain points from product reviews or ad tables, let a strategy node define the opening structure and generate a storyboard, pass a human review gate (with send-back), then compose the film.',
    },
    inputs: {
      productName: {
        label: 'Product name and core selling point',
        placeholder: 'Product name and core differentiation',
        defaultValue: 'Flagship product (replace with your real product and selling point)',
      },
      dataSource: {
        label: 'Review / ad performance table (optional local CSV or API)',
        placeholder: 'Select a review or completion-rate CSV; leave empty to write from selling points',
      },
      audience: {
        label: 'Core buying audience',
        placeholder: 'Typical buyers and usage scenarios',
        defaultValue: 'Everyday shoppers who care about practical experience and word of mouth',
      },
    },
    nodes: {
      n1_fetch: {
        title: '01 Product Data / Table Ingest',
        outputSchema: {
          painPoints: 'Top 3 real pain points',
          rows: 'Raw data rows (up to 200)',
        },
      },
      n2_strategy: {
        title: '02 Data-Driven Strategy',
        outputSchema: {
          hookLine: 'First-3-second hook',
          structure: 'Chosen script structure',
        },
      },
      n3_shots: {
        title: '03 Product Storyboard & Prompts',
        outputSchema: {
          shots: '5-shot storyboard array',
        },
      },
      n3b_script_review: {
        title: '04 Script & Storyboard Review',
        roleLabel: "E-commerce Director Review",
        outputSchema: {
          hookLine: 'Confirmed opening hook',
          shots: 'Confirmed storyboard list',
        },
      },
      n4_export: {
        title: '05 Voice-Over & 1080P Compose',
        outputSchema: {
          mp4Path: 'Exported video path',
        },
      },
    },
    edges: {
      e1: 'Real pain points',
      e2: 'Strategy template',
      e3: 'Storyboard to review',
      e_reject_script: 'Send back to rewrite',
      e4: 'Approved',
    },
  },

  'short-drama-industrial': {
    meta: {
      name: 'Professional Short Drama Pipeline (Script / Assets / Looks / Shots / Video / Film)',
      category: 'Film & Drama',
      description: 'A complete 10-step short-drama pipeline: script ingest -> outline and global settings (review) -> global characters -> character look images (review) -> global scenes -> shot list (review + send-back) -> shot visuals (with references) -> shot videos -> voice and subtitles -> 1080P composition.',
    },
    inputs: {
      topic: {
        label: 'Series title and core dramatic beat',
        placeholder: 'Scene name or core conflict summary',
        defaultValue: 'Episode 1 · Reunion in the Rain',
      },
      dataSource: {
        label: 'Script document / scene outline path (optional)',
        placeholder: 'Choose a Word/MD/TXT script or folder',
      },
      assetFolder: {
        label: 'Actor look / location reference folder (optional)',
        placeholder: 'Matches real footage and turnaround assets automatically',
      },
      ratio: {
        label: 'Output aspect ratio',
        options: ['9:16 vertical HD (1080x1920)', '16:9 landscape HD (1920x1080)'],
        defaultValue: '9:16 vertical HD (1080x1920)',
      },
    },
    nodes: {
      n1_script_ingest: {
        title: '01 Script Ingest & Parse',
        roleLabel: "Script Coordinator",
        outputSchema: {
          rawSummary: 'Script text and scene summary',
        },
      },
      n2_outline_global: {
        title: '02 Outline & Global Settings',
        roleLabel: "Head Director",
        outputSchema: {
          synopsis: 'Scene-by-scene synopsis',
          globalStyle: 'Global art direction & lighting',
          episodeDuration: 'Target episode duration',
          endingLine: 'Emotional closing line',
        },
      },
      n3_global_characters: {
        title: '03 Global Character Setup',
        roleLabel: "Character Styling Director",
        outputSchema: {
          characters: 'Structured character list',
          characterBible: 'Appearance & wardrobe lock words',
        },
      },
      n4_character_looks: {
        title: '04 Character Look Images',
        roleLabel: "Concept Artist",
        outputSchema: {
          visualFrames: 'Character look reference list',
          shotAssets: 'Per-character asset record',
        },
      },
      n5_global_scenes: {
        title: '05 Global Scene Setup',
        roleLabel: "Scene Art Director",
        outputSchema: {
          scenes: 'Global scene list',
          sceneBible: 'Space & lighting lock words',
        },
      },
      n6_shotlist: {
        title: '06 Scene-by-Scene Shot List',
        roleLabel: "Storyboard Director",
        outputSchema: {
          shots: 'Production-grade shot array',
        },
      },
      n7_shot_visuals: {
        title: '07 Shot Visuals (with references)',
        roleLabel: "Storyboard Visual Artist",
        outputSchema: {
          visualFrames: 'Shot visual file list',
          shotAssets: 'Shot visual asset status',
        },
      },
      n8_shot_videos: {
        title: '08 Shot Video Generation',
        roleLabel: "AI Cinematography & Motion",
        outputSchema: {
          videoClips: 'Shot video clip list',
          shotAssets: 'Shot video asset status',
        },
      },
      n9_voice: {
        title: '09 Dialogue Voice-Over & Subtitles',
        roleLabel: "Sound Director",
        outputSchema: {
          voiceTracks: 'Dialogue voice track',
          vttText: 'WebVTT subtitle text',
        },
      },
      n10_compose: {
        title: '10 1080P Composition & Call Sheet',
        roleLabel: "Post-production Compositor",
        outputSchema: {
          mp4Path: '1080P film path',
          callSheetPath: 'Standard call sheet path',
        },
      },
    },
    edges: {
      e12: 'Script text',
      e23: 'Global tone',
      e34: 'Character setup',
      e45: 'Looks approved',
      e56: 'Scene assets',
      e_reject_shotlist: 'Send back to re-plan',
      e67: 'Shot list locked',
      e78: 'First frames',
      e69: 'Storyboard dialogue',
      e810: 'Video clips',
      e910: 'Voice & subtitles',
      e_reject_compose: 'Send back to re-cut',
    },
  },

  'short-drama-pilot': {
    meta: {
      name: 'Micro-Drama Pilot · High-Impact Opening SOP',
      category: 'Short Drama',
      description: 'For micro-dramas and vertical story accounts: build a golden first-3-second conflict hook, a pilot script with a reversal (with human review and send-back), character face-lock setup, shot-by-shot storyboard and a voiced final cut.',
    },
    inputs: {
      logline: {
        label: 'One-line high-concept logline (who does what under which crisis)',
        placeholder: 'Protagonist, sudden crisis and core action',
        defaultValue: 'Old Zhang at the community repair shop fixes a thirty-year-old radio and receives a distress call across time',
      },
      genre: {
        label: 'Genre and payoff type',
        options: ['Urban warmth fantasy', 'Suspense with a hard reversal', 'Workplace comeback comedy', 'Youth campus drama'],
        defaultValue: 'Urban warmth fantasy',
      },
      ratio: {
        label: 'Output aspect ratio',
        options: ['9:16 vertical drama', '16:9 landscape series'],
        defaultValue: '9:16 vertical drama',
      },
    },
    nodes: {
      n1_concept: {
        title: '01 Concept & Hook Setup',
        outputSchema: {
          openingHook: 'First-3-second conflict frame',
          cliffhanger: 'Ending cliffhanger',
        },
      },
      n2_script: {
        title: '02 Pilot Reversal Script Outline',
        outputSchema: {
          episodeTitle: 'Pilot title',
          beats: 'Reversal beats',
          dialogues: 'Core dialogue table',
        },
      },
      n2b_script_review: {
        title: '03 Pilot Script Review',
        roleLabel: "Head Writer Review",
        outputSchema: {
          episodeTitle: 'Approved pilot title',
          beats: 'Approved reversal beats',
          dialogues: 'Approved core dialogue',
        },
      },
      n3_cast: {
        title: '04 Lead Character Face-Lock Setup',
        outputSchema: {
          visualFrames: 'Character reference image',
        },
      },
      n4_storyboard: {
        title: '05 Shot-by-Shot Storyboard & Dialogue',
        outputSchema: {
          shots: 'Pilot storyboard array',
        },
      },
      n5_compose: {
        title: '06 Dialogue Voice-Over & Final Cut',
        outputSchema: {
          vttText: 'WebVTT dialogue subtitles',
          mp4Path: 'Final MP4 path',
        },
      },
    },
    edges: {
      e1: 'Conflict hook',
      e2: 'Script to review',
      e_reject_script: 'Send back to rewrite',
      e3: 'Character locked',
      e4: 'Face consistency',
      e5: 'Dialogue voice-over',
    },
  },

  'product-launch-ad-loop': {
    meta: {
      name: 'Product Launch · Creative & Ad Loop',
      category: 'Advertising & Media Buying',
      description: 'Three-source research -> strategy and storyboard -> human review -> HTML/SVG motion and 3D white-model shots -> free TTS -> FFmpeg final cut -> local ad lab data pull -> attribution -> second-wave human approval -> write-back after approval. The whole pipeline is white-box and editable; a partial send-back only reruns the affected nodes.',
    },
    inputs: {
      productName: {
        label: 'Product name',
        placeholder: 'e.g. AIRA N1 Pro',
        defaultValue: 'New Product N1 Pro',
      },
      externalReviewsFile: { label: 'External competitor and user review data (JSON / CSV / MD)' },
      productSpecFile: { label: 'Internal product spec data (JSON / MD)' },
      pastViralFile: { label: 'Past viral creative breakdown (JSON / MD)' },
      adPlatformUrl: { label: 'Local mock ad platform URL' },
      campaignId: { label: 'Campaign ID' },
      durationSec: {
        label: 'Target duration',
        options: ['30 seconds', '40 seconds', '60 seconds'],
        defaultValue: '40 seconds',
      },
      ratio: {
        label: 'Output aspect ratio',
        options: ['9:16 vertical HD (1080x1920)', '16:9 landscape HD (1920x1080)'],
        defaultValue: '9:16 vertical HD (1080x1920)',
      },
      complianceNote: {
        label: 'Compliance and brand taboos (optional)',
        defaultValue: 'Avoid absolute claims and unverified comparisons; mark demo data clearly.',
      },
    },
    nodes: {
      n1_ingest_sources: {
        title: '01 Merge Three Sources',
        roleLabel: 'Market & Product Research',
        systemPrompt: 'Read the external competitor reviews, internal product spec and past viral creative breakdown at the same time. Produce a traceable fact list and pain-point list. Mark missing data honestly and never invent numbers.',
        outputSchema: {
          sources: 'Merged source data',
          painPoints: 'User pain points',
          calibrationNotes: 'Fact and selling-point calibration',
          rawSummary: 'Three-source summary',
        },
      },
      n2_strategy_storyboard: {
        title: '02 Strategy & Storyboard',
        roleLabel: 'Strategy & Director',
        systemPrompt: 'Based on the three sources, define the launch strategy and a shot-by-shot storyboard. Every shot must include shotNo, shotType, narration, durationSec, visualMode (html or stage3d) and visualBrief. When a 3D white-model product shot is needed, provide a generic stageSpec with camera (distance, height, orbitDeg, fov, keyframes), primitives (box/sphere/cylinder/capsule/torus/ring/disc/cone with position, scale, rotation, material) and waves. Do not invent unsupported specs, prices or comparisons.',
        outputSchema: {
          strategy: 'Strategy statement',
          shots: 'Shot-by-shot storyboard and narration',
          endingLine: 'Closing call to action',
        },
      },
      n3_script_review: {
        title: '03 Human Script & Strategy Review',
        roleLabel: 'Brand & Compliance Review',
        systemPrompt: 'Review the strategy, storyboard and narration against brand and compliance rules. On rejection, write clear revision notes; the system only reruns the rejected node and its downstream nodes, so approved shots are not charged again.',
        outputSchema: {
          strategy: 'Approved strategy',
          shots: 'Approved storyboard',
          endingLine: 'Approved closing line',
        },
      },
      n4_render_visuals: {
        title: '04 HTML/SVG Motion & 3D White-Model Shots',
        roleLabel: 'Motion & White-Model Stage',
        systemPrompt: 'Render the approved storyboard into real MP4 shots: HTML/SVG scenes are captured deterministically at 24fps, and 3D white-model stages are rendered from stageSpec parameters. Never use any video generation model.',
        outputSchema: {
          videoClips: 'Motion clip list',
          totalDurationSec: 'Total clip duration',
        },
      },
      n5_tts_voiceover: {
        title: '05 Free TTS Per-Shot Voice-Over',
        roleLabel: 'Voice & Subtitles',
        systemPrompt: 'Generate real voice-over and WebVTT subtitles for each shot. The voice is resolved from the TTS slot in Model Hub.',
        outputSchema: {
          voiceTracks: 'Per-shot voice tracks',
          vttText: 'Subtitle track',
        },
      },
      n6_compose_launch_video: {
        title: '06 Compose 1080P Final Cut',
        roleLabel: '1080P Final Editor',
        systemPrompt: 'Use local FFmpeg to compose motion clips, voice-over and subtitles into a 1080P H.264/AAC final cut, with subtitle and delivery files.',
        outputSchema: {
          mp4Path: '1080P final cut',
          vttPath: 'Subtitle file',
        },
      },
      n7_ad_fetch_stats: {
        title: '07 Pull First-Wave Ad Stats',
        roleLabel: 'Ad Data Analyst',
        systemPrompt: 'Pull detailed first-wave data from the local mock ad platform over the whitelisted local HTTP endpoint. Keep the full request and response summary.',
        outputSchema: {
          stats: 'First-wave ad stats',
          requestAudit: 'Request audit',
        },
      },
      n8_ad_diagnosis_plan: {
        title: '08 Drop-Off Diagnosis & Second-Wave Plan',
        roleLabel: 'Media Buying Optimizer',
        systemPrompt: 'Read the first-wave stats and diagnose drop-off by second-by-second retention, audience segment and ROI. Output actionable second-wave recommendations. Budget changes must respect the 20% single-change guardrail. Reason only from data and never promise unverified results.',
        outputSchema: {
          diagnosis: 'Drop-off diagnosis',
          actions: 'Second-wave actions',
          budgetShift: 'Budget weight shift',
          summary: 'One-line summary for the approver',
        },
      },
      n9_ad_approval_review: {
        title: '09 Human Second-Wave Approval',
        roleLabel: 'Media Lead / Owner',
        systemPrompt: 'Approve the second-wave budget and creative changes. On rejection, write the reason and send the plan back; the review record is written to the local review ledger. The platform is only written after approval.',
        outputSchema: {
          approved: 'Approval decision',
          diagnosis: 'Approved diagnosis',
          actions: 'Approved actions',
          budgetShift: 'Approved budget',
          summary: 'Approval note',
        },
      },
      n10_ad_apply_optimize: {
        title: '10 Write Back After Approval',
        roleLabel: 'Media Execution',
        systemPrompt: 'Run only after the previous human approval passes. Write the second-wave plan back to the local mock ad platform over the whitelisted local HTTP endpoint and keep the write-back audit.',
        outputSchema: {
          optimizationResult: 'Write-back result',
          requestAudit: 'Write-back audit',
        },
      },
    },
    edges: {
      e1: 'Three-source facts',
      e2: 'Strategy and storyboard to review',
      e_reject_script: 'Rejected · send back to redo strategy and storyboard',
      e3: 'Approved storyboard',
      e_tts: 'Approved narration',
      e_tts_duration: 'Real per-shot voice duration',
      e4: 'Motion clips',
      e5: 'Voice and subtitles',
      e6: 'Final cut and first-wave launch',
      e7: 'First-wave data',
      e8: 'Second-wave plan to review',
      e_reject_plan: 'Rejected · send back to redo the second-wave plan',
      e9: 'Approved · allow write-back',
    },
  },
  'enterprise-data-video-loop': {
    meta: {
      name: 'Enterprise Data-Driven Video & Ad Optimization Loop',
      category: 'Enterprise Loop',
      description: 'Ingest full ad and business tables -> full-table aggregation & attribution -> Gate1 multi-proposal review -> Gate2 style direction -> concurrent batch rendering with VLM auto-QA retry -> Gate3 exception review -> Gate4 compliance sign-off -> ad write-back with shot-level recompute & brand memory persistence.',
    },
    inputs: {
      brandName: {
        label: 'Brand and product name',
        placeholder: 'Enter the brand and hero product for this campaign',
        defaultValue: 'Example Flagship Brand · New Series',
      },
      dataSource: {
        label: 'Business or ad table (CSV/JSON/SQLite)',
        placeholder: 'Select a local CSV/TSV/JSON/SQLite file (leave blank to use sample data)',
        defaultValue: '',
      },
      assetsInput: {
        label: 'Reference assets file or folder (optional: image/video/doc)',
        placeholder: 'Pick footage, product images, videos, or a folder; separate multiple paths with commas or newlines',
        defaultValue: '',
      },
      talentSpec: {
        label: 'Talent & visual style requirements',
        placeholder: 'e.g. Energetic female host in her late 20s, natural window light, crisp pacing',
        defaultValue: '',
      },
      adPlatformUrl: {
        label: 'Ad platform API or mock ad lab URL',
        placeholder: 'e.g. http://127.0.0.1:19850',
        defaultValue: '',
      },
      campaignId: {
        label: 'Campaign ID',
        placeholder: 'Enter active campaign ID',
        defaultValue: 'ent-campaign-01',
      },
      ratio: {
        label: 'Target aspect ratio',
        options: [
          '9:16 Vertical Feed (1080x1920)',
          '1:1 Square Feed (1080x1080)',
          '4:5 Social Portrait (1080x1350)',
          '16:9 Landscape Hero (1920x1080)',
        ],
        defaultValue: '9:16 Vertical Feed (1080x1920)',
      },
      complianceNote: {
        label: 'Compliance and brand taboos',
        placeholder: 'Banned claims, mandatory disclosures or brand rules',
        defaultValue: 'Avoid absolute claims and unverified comparisons; preserve AI-generated labeling.',
      },
    },
    nodes: {
      n1_trigger: {
        title: '01 Trigger Intake & Kickoff',
        roleLabel: 'Workflow Trigger',
        outputSchema: {
          triggered: 'Triggered status',
          triggerType: 'Trigger mode',
        },
      },
      n2_fetch_data: {
        title: '02 Fetch Full Ad & Business Data',
        roleLabel: 'Data Connector',
        outputSchema: {
          rows: 'Full ad table rows',
          aggregates: 'Full-table aggregation stats',
          summary: 'Data summary',
          calibrationNotes: 'Aggregation summary',
          assetsSummary: 'User reference assets summary',
          talentSpec: 'Talent & style requirements',
        },
      },
      n3_attribution: {
        title: '03 Attribution & Multi-Proposal Compare',
        roleLabel: 'Senior Media Strategist',
        outputSchema: {
          diagnosis: 'Data attribution findings',
          proposals: 'Multi-proposal comparison list',
          shots: 'Recommended storyboard',
        },
      },
      n4_gate1_proposal: {
        title: '04 Gate1 Proposal Review',
        roleLabel: 'Marketing Lead Review',
        outputSchema: {
          diagnosis: 'Approved attribution findings',
          proposals: 'Approved primary proposal',
          shots: 'Approved storyboard',
        },
      },
      n5_style_plan: {
        title: '05 Style Direction & Options',
        roleLabel: 'Art Director',
        outputSchema: {
          styleOptions: 'Visual style options',
          shots: 'Styled storyboard',
        },
      },
      n6_gate2_style: {
        title: '06 Gate2 Style Approval',
        roleLabel: 'Brand Visual Director',
        outputSchema: {
          styleOptions: 'Approved visual style',
          shots: 'Style-locked storyboard',
        },
      },
      n7_batch_visuals: {
        title: '07 Concurrent Batch Visual Generation',
        roleLabel: 'Visual Production Cluster',
        outputSchema: {
          visualFrames: 'Per-shot visual frames',
          shotAssets: 'Per-shot asset records',
        },
      },
      n8_batch_voice: {
        title: '08 Parallel Voice-Over & Subtitles',
        roleLabel: 'Voice & Subtitle Team',
        outputSchema: {
          voiceTracks: 'Per-shot audio tracks',
          vttText: 'WebVTT subtitle text',
        },
      },
      n9_vlm_qa: {
        title: '09 VLM Auto-QA & Selective Retry',
        roleLabel: 'Multimodal QA Judge',
        outputSchema: {
          passed: 'Auto-QA verdict',
          avgScore: 'Average QA score',
          failedShotIndices: 'Failed shot indices',
        },
      },
      n10_gate3_exception: {
        title: '10 Gate3 Exception Review',
        roleLabel: 'Exception Editor',
        outputSchema: {
          passed: 'Review release status',
          failedShotIndices: 'Shots to rework',
        },
      },
      n11_compose: {
        title: '11 Multi-Ratio Film Compose',
        roleLabel: 'Post-Production Center',
        outputSchema: {
          mp4Path: 'Final MP4 path',
          partialPlaceholder: 'Partial placeholder flag',
          placeholderShots: 'Placeholder shot indices',
        },
      },
      n12_gate4_compliance: {
        title: '12 Gate4 Compliance Sign-Off',
        roleLabel: 'Legal & Brand Final Review',
        outputSchema: {
          mp4Path: 'Approved MP4 path',
          approved: 'Final sign-off status',
        },
      },
      n13_writeback_ad: {
        title: '13 Ad Feedback Write-Back & Recompute',
        roleLabel: 'Ad Write-Back Connector',
        outputSchema: {
          optimizationResult: 'Write-back result',
          calibrationNotes: 'Drop-off recompute notes',
        },
      },
      n14_memory_write: {
        title: '14 Brand Memory Persistence',
        roleLabel: 'Knowledge Engine',
        outputSchema: {
          writtenCount: 'Written memory count',
          memoryFile: 'Brand memory file path',
        },
      },
    },
    edges: {
      e1: 'Start data pull',
      e2: 'Aggregated stats',
      e3: 'Proposals to review',
      e_rej_g1: 'Send back to refine proposals',
      e4: 'Selected proposal',
      e5: 'Style options to review',
      e_rej_g2: 'Send back to adjust style',
      e6: 'Batch visuals',
      e7: 'Parallel voice-over',
      e8: 'Frames to QA',
      e9: 'Exceptions to review',
      e_rej_g3: 'Re-render flagged shots',
      e10: 'QA released',
      e11: 'Audio & subtitles',
      e12: 'Final cut review',
      e13: 'Signed write-back',
      e14: 'Persist memory',
    },
  },
  'brand-design-video-sync': {
    meta: {
      name: 'Brand Design & Video Sync · Joint Delivery SOP',
      category: 'Design Sync',
      description: 'Read DESIGN.md & token evidence -> generate live interactive marketing page/deck and palette-synced storyboard video in parallel -> 5D design critique + VLM video QA -> human sign-off -> joint delivery & brand visual DNA persistence.',
    },
    inputs: {
      brandName: {
        label: 'Brand name',
        placeholder: 'Enter the brand name for joint delivery',
        defaultValue: 'Simple Craft Studio',
      },
      designDocFile: {
        label: 'DESIGN.md or design guide file (optional)',
        placeholder: 'Select local DESIGN.md, brand book or token JSON',
        defaultValue: '',
      },
      artifactType: {
        label: 'Interactive design artifact type',
        options: [
          'Live Interactive Marketing Page',
          'Hi-Fi Product Deck',
          'Mobile Interactive Prototype',
        ],
        defaultValue: 'Live Interactive Marketing Page',
      },
      ratio: {
        label: 'Synced video aspect ratio',
        options: [
          '16:9 Landscape Hero (1920x1080)',
          '9:16 Vertical Promo (1080x1920)',
          '1:1 Square Social (1080x1080)',
        ],
        defaultValue: '16:9 Landscape Hero (1920x1080)',
      },
    },
    nodes: {
      n1_read_design: {
        title: '01 Read DESIGN.md & Token Evidence',
        roleLabel: 'Design System Analyst',
        outputSchema: {
          rawSummary: 'Design guide summary',
          tokens: 'Extracted design tokens',
        },
      },
      n2_script_sync: {
        title: '02 Synced Brand Copy & Storyboard',
        roleLabel: 'Creative Director',
        outputSchema: {
          pageOutline: 'Page and deck architecture',
          shots: 'Palette-synced video storyboard',
          endingLine: 'Brand closing slogan',
        },
      },
      n3_design_artifact: {
        title: '03 Generate Live Marketing Page / Deck',
        roleLabel: 'Design Studio Engine',
        outputSchema: {
          manifestPath: 'Design artifact manifest path',
          outputDir: 'Design artifact directory',
        },
      },
      n4_video_frames: {
        title: '04 Generate Palette-Synced Storyboard Frames',
        roleLabel: 'Visual Storyboard Team',
        outputSchema: {
          visualFrames: 'Palette-synced storyboard frames',
          shotAssets: 'Per-shot asset records',
        },
      },
      n5_design_critique: {
        title: '05 5D Design Critique & VLM Video QA',
        roleLabel: 'Joint QA Reviewer',
        outputSchema: {
          passed: 'Joint QA verdict',
          avgScore: 'Composite 5D score',
          failedShotIndices: 'Shots needing review',
        },
      },
      n6_compose_video: {
        title: '06 Compose Synced Brand Video',
        roleLabel: 'Post-Production Editor',
        outputSchema: {
          mp4Path: 'Final video path',
          deliveryMode: 'Delivery mode',
        },
      },
      n7_joint_review: {
        title: '07 Joint Delivery Sign-Off',
        roleLabel: 'Project Director Review',
        outputSchema: {
          mp4Path: 'Approved video path',
          manifestPath: 'Approved design artifact path',
        },
      },
      n8_memory_sync: {
        title: '08 Persist Brand Visual DNA',
        roleLabel: 'Brand Memory Writer',
        outputSchema: {
          writtenCount: 'Written memory count',
          memoryFile: 'Brand memory path',
        },
      },
    },
    edges: {
      e1: 'Design tokens',
      e2: 'Page architecture',
      e3: 'Synced storyboard',
      e4: 'Page to critique',
      e5: 'Frames to QA',
      e6: 'QA passed',
      e7: 'Joint review',
      e_rej_critique: 'Send back to align style',
      e8: 'Persist visual DNA',
    },
  },
};

const ROLE_LABEL_EN = {
  '需求输入': 'Brief intake',
  '站长输入': 'Operator input',
  '数据与工具': 'Data & tools',
  '导演 / 文本智能体': 'Director / Text Agent',
  '分镜与角色生图': 'Storyboard & Character Visuals',
  '动态视频生成': 'Motion Video',
  'HTML/SVG 动效渲染': 'HTML/SVG Motion Renderer',
  'HTML/SVG 动效': 'HTML/SVG Motion',
  '人工审核卡点': 'Human review gate',
  '顶层大脑': 'Lead brain',
  '文案工兵': 'Copywriter',
  '分镜与画面预览': 'Storyboard & visual preview',
  '站长审批': 'Operator approval',
  '站长终审': 'Operator final review',
  '顶层大脑 · 视觉指导': 'Lead brain · visual direction',
  '交付': 'Delivery',
  '品牌编导审核': 'Brand Director Review',
  '数据分析师': 'Data Analyst',
  '投放策略专家': 'Campaign Strategist',
  '营销总监助理': "Marketing Director's Assistant",
  '营销总监审核': 'Marketing Director Review',
  '中文配音与字幕': 'Voice & subtitles',
  '本地成片合成': 'Local film composition',
  '制片统筹': 'Production Coordinator',
  '投流数据校准': 'Ad Data Calibration',
  '编导撰写': 'Writer-Director',
  '编导审核': 'Director Review',
  '视觉资产装配': 'Visual Asset Assembly',
  '配音与字幕师': 'Voice & Subtitles',
  '后期合成师': 'Post-production Compositor',
  '投流策略师': 'Ad Strategist',
  '钩子文案专家': 'Hook Copywriter',
  '短视频编导': 'Short-video Director',
  '投放审片主管': 'Ad Review Supervisor',
  '视觉设计师': 'Visual Designer',
  '电商编导审核': 'E-commerce Director Review',
  '总编导审核': 'Lead Director Review',
  '剧本统筹': 'Script Coordinator',
  '总导演': 'Head Director',
  '人物造型指导': 'Character Styling Director',
  '美术概念师': 'Concept Artist',
  '场景美术指导': 'Scene Art Director',
  '分镜导演': 'Storyboard Director',
  '分镜视觉师': 'Storyboard Visual Artist',
  'AI 摄影与动态生成': 'AI Cinematography & Motion',
  '声音指导': 'Sound Director',
  '总编剧审核': 'Head Writer Review',
  '企业数据连接器': 'Enterprise Data Connector',
  '设计稿 / 交互页生成': 'Design Artifact / Live Page',
  '视觉多模态质检': 'VLM Multimodal QA',
  '条件路由分支': 'Conditional Router',
  '批量并发扇出': 'Batch Fan-Out',
  '分支结果归约': 'Branch Reduce',
  '子工作流调用': 'Subflow Call',
  '品牌记忆回写': 'Brand Memory Write',
  '事件与定时触发': 'Event / Schedule Trigger',
};

function isEnglish(locale) {
  return /^en(-|$)/i.test(String(locale || ''));
}

function applyNodeOverride(node, override) {
  if (!node) return node;
  if (!override) {
    return node.roleLabel && ROLE_LABEL_EN[node.roleLabel]
      ? { ...node, roleLabel: ROLE_LABEL_EN[node.roleLabel] }
      : node;
  }
  const next = { ...node };
  if (override.title) next.title = override.title;
  if (override.roleLabel) next.roleLabel = override.roleLabel;
  else if (next.roleLabel && ROLE_LABEL_EN[next.roleLabel]) next.roleLabel = ROLE_LABEL_EN[next.roleLabel];
  if (override.systemPrompt) next.systemPrompt = override.systemPrompt;
  if (Array.isArray(node.outputSchema) && override.outputSchema) {
    next.outputSchema = node.outputSchema.map((field) => {
      const label = override.outputSchema[field?.key];
      return label ? { ...field, label } : field;
    });
  }
  return next;
}

/**
 * 按语言本地化官方模板副本。未知模板或中文返回原对象（不复制）。
 */
function localizeSop(sop, locale) {
  if (!sop || typeof sop !== 'object' || !isEnglish(locale)) return sop;
  const override = EN_TEMPLATES[sop.meta?.id];
  if (!override) return sop;
  const next = JSON.parse(JSON.stringify(sop));
  next.meta = {
    ...next.meta,
    ...(override.meta || {}),
    locale: 'en-US',
  };
  if (Array.isArray(next.inputs) && override.inputs) {
    next.inputs = next.inputs.map((input) => {
      const ov = override.inputs[input?.key];
      if (!ov) return input;
      const merged = { ...input };
      if (ov.label) merged.label = ov.label;
      if (ov.placeholder !== undefined) merged.placeholder = ov.placeholder;
      if (ov.defaultValue !== undefined) merged.defaultValue = ov.defaultValue;
      if (Array.isArray(ov.options)) merged.options = ov.options.slice();
      return merged;
    });
  }
  if (Array.isArray(next.nodes) && override.nodes) {
    next.nodes = next.nodes.map((node) => applyNodeOverride(node, override.nodes[node?.id]));
  }
  if (Array.isArray(next.edges) && override.edges) {
    next.edges = next.edges.map((edge) => (
      override.edges[edge?.id] ? { ...edge, label: override.edges[edge.id] } : edge
    ));
  }
  return next;
}

function hasEnglishTemplate(id) {
  return Boolean(EN_TEMPLATES[id]);
}

module.exports = { EN_TEMPLATES, localizeSop, hasEnglishTemplate, isEnglish };
