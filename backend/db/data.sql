-- Public provider, capability, model and price seeds. Apply after schema.sql as its owner.
-- No credentials, accounts, validation evidence, releases or wallet records.
-- Identical version replay is a no-op; conflicting content fails the transaction.
DO $seed$
DECLARE provider_seed jsonb; version_seed jsonb; capability_seed jsonb;
BEGIN
    FOR provider_seed IN SELECT value FROM jsonb_array_elements(
$provider_presets$
[{"id":"6da07a10-0000-4000-8000-000000000001","slug":"volcengine-ark","versions":[{"id":"6da07a11-0000-4000-8000-000000000001","version_no":1,"payload":{"schema_version":1,"name":"火山方舟","config":{"adapter_key":"volcengine_ark","base_url":"https://ark.cn-beijing.volces.com/api/v3","region":"domestic","capabilities":["video"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"a357018c3c198f6d58123c99cca6978fe6068a44e48b3794a0bcef2dbf9ed078"},{"id":"6da07a12-0000-4000-8000-000000000001","version_no":2,"payload":{"schema_version":1,"name":"火山方舟","config":{"adapter_key":"volcengine_ark","base_url":"https://ark.cn-beijing.volces.com/api/v3","region":"domestic","capabilities":["video","text","image"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"77174ea84bdea57c6c3eef8fc352d2eb02a5c1db13645a3c801a05de33b7c94c"},{"id":"6da07a13-0000-4000-8000-000000000001","version_no":3,"payload":{"schema_version":1,"name":"火山方舟","config":{"adapter_key":"volcengine_ark","base_url":"https://ark.cn-beijing.volces.com/api/v3","region":"domestic","capabilities":["video","text","image"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"77174ea84bdea57c6c3eef8fc352d2eb02a5c1db13645a3c801a05de33b7c94c"},{"id":"6da07a14-0000-4000-8000-000000000001","version_no":4,"payload":{"schema_version":1,"name":"火山方舟","config":{"adapter_key":"volcengine_ark","base_url":"https://ark.cn-beijing.volces.com/api/v3","region":"domestic","capabilities":["video","text","image"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"77174ea84bdea57c6c3eef8fc352d2eb02a5c1db13645a3c801a05de33b7c94c"}]},{"id":"6da07a10-0000-4000-8000-000000000002","slug":"openrouter","versions":[{"id":"6da07a11-0000-4000-8000-000000000002","version_no":1,"payload":{"schema_version":1,"name":"OpenRouter","config":{"adapter_key":"openrouter","base_url":"https://openrouter.ai/api/v1","region":"overseas","capabilities":["text","image","video"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"621b784416c935788a8fe5a39a9775a3eed7651307db4c2f14c646cab165b765"}]},{"id":"6da07a10-0000-4000-8000-000000000003","slug":"byteplus","versions":[{"id":"6da07a11-0000-4000-8000-000000000003","version_no":1,"payload":{"schema_version":1,"name":"BytePlus","config":{"adapter_key":"byteplus","base_url":"https://ark.ap-southeast.bytepluses.com/api/v3","region":"overseas","capabilities":["text","image"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"fc1f34a321b3e757a5dce883b5e6bf8cb964844f37f4b5c09c1f5e9a917aedcc"}]},{"id":"6da07a10-0000-4000-8000-000000000004","slug":"deepseek","versions":[{"id":"6da07a11-0000-4000-8000-000000000004","version_no":1,"payload":{"schema_version":1,"name":"DeepSeek","config":{"adapter_key":"deepseek","base_url":"https://api.deepseek.com","region":"domestic","capabilities":["text"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"da870135adccd6c8d3f5ab3073ed31876fcef9c6b654c90286f5cdc2290c8f79"}]},{"id":"6da07a10-0000-4000-8000-000000000006","slug":"volcengine-music","versions":[{"id":"6da07a11-0000-4000-8000-000000000006","version_no":1,"payload":{"schema_version":1,"name":"火山音乐","config":{"adapter_key":"volcengine_music","base_url":"https://open.volcengineapi.com","region":"domestic","capabilities":["audio"],"timeout_seconds":120,"concurrency_limit":1,"rate_limit_per_min":60}},"content_hash":"8af0295bcce95bb3160c92bce6a4dda84ed9f66959b53f389d6501c1f1f83ad3"}]},{"id":"6da07a10-0000-4000-8000-000000000007","slug":"volcengine-avatar","versions":[{"id":"6da07a11-0000-4000-8000-000000000007","version_no":1,"payload":{"schema_version":1,"name":"即梦数字人","config":{"adapter_key":"volcengine_avatar","base_url":"https://openapi.cv.volces.com","region":"domestic","capabilities":["video"],"timeout_seconds":120,"concurrency_limit":1,"rate_limit_per_min":30}},"content_hash":"2bd16ed1469e578935a2de777add2d627c799db26d84d4202bb1d01919ac95e2"}]},{"id":"6da07a10-0000-4000-8000-000000000008","slug":"volcengine-motion","versions":[{"id":"6da07a11-0000-4000-8000-000000000008","version_no":1,"payload":{"schema_version":1,"name":"即梦动作模仿","config":{"adapter_key":"volcengine_motion","base_url":"https://openapi.cv.volces.com","region":"domestic","capabilities":["video"],"timeout_seconds":120,"concurrency_limit":1,"rate_limit_per_min":30}},"content_hash":"7df763c7f974d3654c6ef0de51c17e95ee6bb50737cd7101ef4afb7919e243a5"}]},{"id":"6da07a10-0000-4000-8000-000000000005","slug":"volcengine-speech","versions":[{"id":"6da07a11-0000-4000-8000-000000000005","version_no":1,"payload":{"schema_version":1,"name":"豆包语音","config":{"adapter_key":"volcengine_speech","base_url":"https://openspeech.bytedance.com/api/v3","region":"domestic","capabilities":["audio"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"eab8b04b9e1de10b21827a6c2603ffed795f326f9b617d801bc99f275f196b0c"},{"id":"6da07a12-0000-4000-8000-000000000005","version_no":2,"payload":{"schema_version":1,"name":"豆包语音","config":{"adapter_key":"volcengine_speech","base_url":"https://openspeech.bytedance.com/api/v3","region":"domestic","capabilities":["audio"],"timeout_seconds":300,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"76c0029f543321dec270d711133d523c3ad91eb8819eab84eca7459780986682"}]},{"id":"6da07a10-0000-4000-8000-000000000009","slug":"openai","versions":[{"id":"6da07a11-0000-4000-8000-000000000009","version_no":1,"payload":{"schema_version":1,"name":"OpenAI","config":{"adapter_key":"openai","base_url":"https://api.openai.com/v1","region":"overseas","capabilities":["text","image"],"timeout_seconds":120,"concurrency_limit":2,"rate_limit_per_min":30}},"content_hash":"adf7b0f4aafb3fcf51928c275d6e501d509f0b0009a576bb56570e8fdae66be5"}]}]
$provider_presets$::jsonb) LOOP
        INSERT INTO catalog.provider_preset(id,slug,origin)
        VALUES ((provider_seed->>'id')::uuid,provider_seed->>'slug','builtin')
        ON CONFLICT (slug) DO NOTHING;
        IF NOT EXISTS (SELECT 1 FROM catalog.provider_preset WHERE id=(provider_seed->>'id')::uuid AND slug=provider_seed->>'slug' AND origin='builtin') THEN
            RAISE EXCEPTION 'public provider seed identity conflict: %', provider_seed->>'slug';
        END IF;
        FOR version_seed IN SELECT value FROM jsonb_array_elements(provider_seed->'versions') LOOP
            INSERT INTO catalog.provider_preset_version(id,preset_id,version_no,payload,content_hash)
            VALUES ((version_seed->>'id')::uuid,(provider_seed->>'id')::uuid,(version_seed->>'version_no')::integer,version_seed->'payload',version_seed->>'content_hash')
            ON CONFLICT (preset_id,version_no) DO NOTHING;
            IF NOT EXISTS (SELECT 1 FROM catalog.provider_preset_version WHERE id=(version_seed->>'id')::uuid AND preset_id=(provider_seed->>'id')::uuid AND version_no=(version_seed->>'version_no')::integer AND payload=version_seed->'payload' AND content_hash=version_seed->>'content_hash') THEN
                RAISE EXCEPTION 'public preset seed version conflict: %',version_seed->>'id';
            END IF;
        END LOOP;
    END LOOP;
    FOR capability_seed IN SELECT value FROM jsonb_array_elements(
$capability_presets$
[{"id":"6da07a12-0000-4000-8000-000000000001","key":"text.generate","output_type":"json","modes":["text_to_text"],"input_roles":["prompt"]},{"id":"6da07a12-0000-4000-8000-000000000002","key":"image.generate","output_type":"image","legacy_modes":["text2image","image2image"],"modes":["text2image","image2image","image_layers"],"input_roles":["prompt","reference_image","subject"]},{"id":"6da07a12-0000-4000-8000-000000000003","key":"video.generate","output_type":"video","legacy_modes":["omni_reference","image2video","motion","text2video","avatar"],"modes":["omni_reference","image2video","motion","text2video","avatar","video_edit","video_extend"],"input_roles":["driving_video","character_image","last_frame","reference_audio","driving_audio","reference_image","prompt","subject","reference_video","first_frame"]},{"id":"6da07a12-0000-4000-8000-000000000004","key":"audio.generate","output_type":"audio","modes":["omni_audio","music_instrumental","text2audio","music_song"],"input_roles":["reference_audio","reference_image","prompt"]}]
$capability_presets$::jsonb) LOOP
        INSERT INTO catalog.capability(id,key,output_type,modes,input_roles)
        VALUES ((capability_seed->>'id')::uuid,capability_seed->>'key',capability_seed->>'output_type',ARRAY(SELECT jsonb_array_elements_text(capability_seed->'modes')),ARRAY(SELECT jsonb_array_elements_text(capability_seed->'input_roles')))
        ON CONFLICT (key) DO NOTHING;
        -- Extend only the exact previously seeded capability contracts.
        UPDATE catalog.capability
        SET modes=ARRAY(SELECT jsonb_array_elements_text(capability_seed->'modes'))
        WHERE id=(capability_seed->>'id')::uuid AND key=capability_seed->>'key'
          AND output_type=capability_seed->>'output_type' AND to_jsonb(input_roles)=capability_seed->'input_roles'
          AND to_jsonb(modes)=capability_seed->'legacy_modes';
        IF NOT EXISTS (SELECT 1 FROM catalog.capability WHERE id=(capability_seed->>'id')::uuid AND key=capability_seed->>'key' AND output_type=capability_seed->>'output_type' AND to_jsonb(modes)=capability_seed->'modes' AND to_jsonb(input_roles)=capability_seed->'input_roles') THEN
            RAISE EXCEPTION 'public capability seed conflict: %',capability_seed->>'key';
        END IF;
    END LOOP;
END $seed$;

WITH RECURSIVE models AS (
    SELECT value AS entry FROM jsonb_array_elements(
$model_presets$
[
{"slug":"volcengine-ark","ordinal":0,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.1 Pro","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096},{"field":"thinking","label":"思考模式","component":"select","type":"string","enum":["disabled"],"default":"disabled"}],"supports_query":false},"key":"ark-chat","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-1-pro-260915","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":1,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.1 Lite","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096},{"field":"thinking","label":"思考模式","component":"select","type":"string","enum":["disabled"],"default":"disabled"}],"supports_query":false},"key":"ark-chat-lite","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-1-lite-260915","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":2,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.1 Turbo","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096},{"field":"thinking","label":"思考模式","component":"select","type":"string","enum":["disabled"],"default":"disabled"}],"supports_query":false},"key":"ark-chat-turbo","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-1-turbo-260628","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":3,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed Evolving","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096},{"field":"thinking","label":"思考模式","component":"select","type":"string","enum":["disabled"],"default":"disabled"}],"supports_query":false},"key":"ark-seed-evolving","lifecycle":"alias","modes":["text_to_text"],"provider_model_id":"doubao-seed-evolving","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":4,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.1 Pro · 260628","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-chat-pro-0628","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-1-pro-260628","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":5,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.0 Lite","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-chat-lite-20","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-0-lite-260428","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":6,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.0 Mini","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-chat-mini-20","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-0-mini-260428","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":7,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed Character","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-character","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-character-260628","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":8,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed Character · 251128","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-character-251128","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-character-251128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":9,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed Translation","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-translation","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"doubao-seed-translation-250915","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":10,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Kimi K3.1 Pro","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-kimi-k31","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"kimi-k3-1-pro-261024","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":11,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"DeepSeek V4.1 Flash","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-deepseek-v41","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"deepseek-v4-1-flash-261017","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":12,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"DeepSeek V4.1 Flash · 260910","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-deepseek-v41-0910","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"deepseek-v4-1-flash-260910","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":13,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"DeepSeek V4.1 Flash Economy","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-deepseek-economy","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"deepseek-v4-1-flash-economy-261017","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":14,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"DeepSeek V4 Pro GA","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096},{"field":"thinking","label":"思考模式","component":"select","type":"string","enum":["disabled"],"default":"disabled"}],"supports_query":false},"key":"ark-deepseek-pro-ga","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"deepseek-v4-pro-ga-260813","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":15,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"DeepSeek V4 Flash GA","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-deepseek-flash-ga","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"deepseek-v4-flash-ga-260731","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":16,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.0 Pro · 260215","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-chat-pro-20-old","lifecycle":"sunsetting","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-0-pro-260215","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":17,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.0 Lite · 260215","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-chat-lite-20-old","lifecycle":"sunsetting","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-0-lite-260215","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":18,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.0 Mini · 260215","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-chat-mini-20-old","lifecycle":"sunsetting","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-0-mini-260215","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":19,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"Doubao Seed 2.0 Code Preview","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-code-20-preview","lifecycle":"sunsetting","modes":["text_to_text"],"provider_model_id":"doubao-seed-2-0-code-preview-260215","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":20,"model":{"adapter_key":"volcengine_ark","capability":"text.generate","display_name":"DeepSeek V4 Pro · 260425","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ark-deepseek-pro-old","lifecycle":"sunsetting","modes":["text_to_text"],"provider_model_id":"deepseek-v4-pro-260425","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":21,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 5.0 Pro","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"2K"}],"supports_query":false},"key":"ark-image-pro-50","lifecycle":"active","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"doubao-seedream-5-0-pro-260628","requires_model_selection":false,"reviewed_at":"2026-11-03","source_url":"https://docs.volcengine.com/docs/ark/image-generation-api","metering_strategy":"image_pixels_tiers_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":22,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 5.0 Flash","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"2K"}],"supports_query":false},"key":"ark-image-flash-50","lifecycle":"active","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"doubao-seedream-5-0-flash-260915","requires_model_selection":false,"reviewed_at":"2026-11-03","source_url":"https://docs.volcengine.com/docs/ark/image-generation-api","metering_strategy":"image_flat_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":23,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 5.0 Lite","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["2K","4K"],"default":"2K"}],"supports_query":false},"key":"ark-image-lite-50","lifecycle":"sunsetting","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"doubao-seedream-5-0-260128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":24,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 4.5","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["2K","4K"],"default":"2K"}],"supports_query":false},"key":"ark-image","lifecycle":"sunsetting","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"doubao-seedream-4-5-251128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":25,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 4.0","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["2K","4K"],"default":"2K"}],"supports_query":false},"key":"ark-image-40","lifecycle":"sunsetting","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"doubao-seedream-4-0-250828","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":26,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.5","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":30,"_total_videos":10,"_total_audios":10,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":30,"types":["image"],"for_modes":["omni_reference"]},"reference_video":{"max_count":10,"types":["video"],"for_modes":["omni_reference"]},"reference_audio":{"max_count":10,"types":["audio"],"for_modes":["omni_reference"]},"subject":{"max_count":30,"types":["image","video","audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":30000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p","1080p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","for_modes":["text2video","omni_reference"],"enum":["16:9","9:16","1:1","4:3","3:4","21:9"],"default":"16:9"},{"field":"generate_audio","label":"生成声音","component":"switch","type":"boolean","default":true}],"supports_query":true},"key":"ark-video-25","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-5-260628","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":27,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p","1080p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"}],"supports_query":true},"key":"ark-video","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-260128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":28,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0 Fast","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"}],"supports_query":true},"key":"ark-video-fast","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-fast-260128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":29,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0 Mini","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"}],"supports_query":true},"key":"ark-video-mini","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-mini-260615","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":32,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.5 Flash","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":30,"_total_videos":10,"_total_audios":10,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":30,"types":["image"],"for_modes":["omni_reference"]},"reference_video":{"max_count":10,"types":["video"],"for_modes":["omni_reference"]},"reference_audio":{"max_count":10,"types":["audio"],"for_modes":["omni_reference"]},"subject":{"max_count":30,"types":["image","video","audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":30000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","for_modes":["text2video","omni_reference"],"enum":["16:9","9:16","1:1","4:3","3:4","21:9"],"default":"16:9"},{"field":"generate_audio","label":"生成声音","component":"switch","type":"boolean","default":true}],"supports_query":true},"key":"ark-video-25-flash","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-5-flash-261115","requires_model_selection":false,"reviewed_at":"2026-11-27","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":30,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 1.0 Pro","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":2,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":2000,"max":12000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p","1080p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"}],"supports_query":true},"key":"ark-video-10","lifecycle":"sunsetting","modes":["text2video","image2video"],"provider_model_id":"doubao-seedance-1-0-pro-250528","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":31,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 1.0 Pro Fast","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":1,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":2000,"max":12000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p","1080p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"}],"supports_query":true},"key":"ark-video-10-fast","lifecycle":"sunsetting","modes":["text2video","image2video"],"provider_model_id":"doubao-seedance-1-0-pro-fast-251015","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000001"},
{"slug":"openrouter","ordinal":0,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"GPT-6.1 Sol","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gpt-6-1-sol","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"openai/gpt-6.1-sol","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":1,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"GPT-6.1 Terra","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gpt-6-1-terra","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"openai/gpt-6.1-terra","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":2,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"o3 Pro","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-o3-pro","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"openai/o3-pro","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":3,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"o3","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-o3","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"openai/o3","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":4,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"GPT-5.4","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gpt-5-4","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"openai/gpt-5.4","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":5,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"GPT-4o","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gpt-4o","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"openai/gpt-4o","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":6,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Claude Sonnet 5.5","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-claude-sonnet-5-5","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"anthropic/claude-sonnet-5.5","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":7,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Claude Opus 5.5","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-claude-opus-5-5","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"anthropic/claude-opus-5.5","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":8,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Claude Haiku 5.5","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-claude-haiku-5-5","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"anthropic/claude-haiku-5.5","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":9,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Claude Sonnet 4.6","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-claude-sonnet-4-6","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"anthropic/claude-sonnet-4.6","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":10,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Claude Opus 4.6","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-claude-opus-4-6","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"anthropic/claude-opus-4.6","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":11,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Gemini 4 Argon","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gemini-4-argon","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"google/gemini-4-argon","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":12,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Gemini 3.8 Flash","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gemini-3-8-flash","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"google/gemini-3.8-flash","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":13,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Gemini 3.7 Flash","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gemini-3-7-flash","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"google/gemini-3.7-flash","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":14,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Gemini 2.5 Pro","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gemini-2-5-pro","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"google/gemini-2.5-pro","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":15,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Gemini 2.5 Flash","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-gemini-2-5-flash","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"google/gemini-2.5-flash","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":16,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Grok 4.7","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-grok-4-7","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"x-ai/grok-4.7","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":17,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Grok 4.6","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-grok-4-6","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"x-ai/grok-4.6","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":18,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Grok 4.5","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-grok-4-5","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"x-ai/grok-4.5","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":19,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Grok 4.3","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-grok-4-3","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"x-ai/grok-4.3","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":20,"model":{"adapter_key":"openrouter","capability":"text.generate","display_name":"Grok 4.20","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"or-grok-4-20","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"x-ai/grok-4.20","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":21,"model":{"adapter_key":"openrouter","capability":"image.generate","display_name":"GPT Image 2","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[],"supports_query":false},"key":"or-gpt-image","lifecycle":"active","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"openai/gpt-image-2","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/images/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"openrouter","ordinal":22,"model":{"adapter_key":"openrouter","capability":"image.generate","display_name":"Nano Banana 2","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[],"supports_query":false},"key":"or-gemini-image","lifecycle":"active","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"google/gemini-3.1-flash-image","requires_model_selection":false,"reviewed_at":"2026-11-02","source_url":"https://openrouter.ai/api/v1/images/models","metering_strategy":"provider_invoice_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000002"},
{"slug":"byteplus","ordinal":0,"model":{"adapter_key":"byteplus","capability":"text.generate","display_name":"BytePlus 文本 · 选择账号型号","key":"bp-chat","lifecycle":"account_selection","modes":["text_to_text"],"provider_model_id":"","requires_model_selection":true,"reviewed_at":"2026-10-20","source_url":"https://docs.byteplus.com/en/docs/modelark/model-list","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000003"},
{"slug":"byteplus","ordinal":1,"model":{"adapter_key":"byteplus","capability":"image.generate","display_name":"Seedream · 选择海外账号型号","key":"bp-image","lifecycle":"account_selection","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"","requires_model_selection":true,"reviewed_at":"2026-10-20","source_url":"https://docs.byteplus.com/en/docs/modelark/model-list","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000003"},
{"slug":"byteplus","ordinal":2,"model":{"adapter_key":"byteplus","capability":"image.generate","display_name":"Seedream 5.0 Pro · AP","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"2K"}],"supports_query":false},"key":"bp-image-pro-50","lifecycle":"unknown","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"dola-seedream-5-0-pro-260628","requires_model_selection":false,"reviewed_at":"2026-11-05","source_url":"https://docs.byteplus.com/en/docs/modelark/model-list","metering_strategy":"image_pixels_tiers_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000003"},
{"slug":"byteplus","ordinal":3,"model":{"adapter_key":"byteplus","capability":"image.generate","display_name":"Seedream 5.0 Flash · AP","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"2K"}],"supports_query":false},"key":"bp-image-flash-50","lifecycle":"unknown","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"dola-seedream-5-0-flash-260915","requires_model_selection":false,"reviewed_at":"2026-11-05","source_url":"https://docs.byteplus.com/en/docs/modelark/model-list","metering_strategy":"image_flat_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000003"},
{"slug":"deepseek","ordinal":0,"model":{"adapter_key":"deepseek","capability":"text.generate","display_name":"DeepSeek Flash","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ds-flash","lifecycle":"alias","modes":["text_to_text"],"provider_model_id":"deepseek-flash","requires_model_selection":false,"reviewed_at":"2026-10-20","source_url":"https://api-docs.deepseek.com/api/list-models/","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000004"},
{"slug":"deepseek","ordinal":1,"model":{"adapter_key":"deepseek","capability":"text.generate","display_name":"DeepSeek V4 Pro","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"ds-pro","lifecycle":"alias","modes":["text_to_text"],"provider_model_id":"deepseek-v4-pro","requires_model_selection":false,"reviewed_at":"2026-10-20","source_url":"https://api-docs.deepseek.com/api/list-models/","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000004"},
{"slug":"volcengine-music","ordinal":0,"model":{"adapter_key":"volcengine_music","capability":"audio.generate","display_name":"火山音乐 v5","execution":{"expected_max_ms":3600000,"limits":{"durations_ms":[1000,2000,3000,4000,5000,6000,7000,8000,9000,10000,11000,12000,13000,14000,15000,16000,17000,18000,19000,20000,21000,22000,23000,24000,25000,26000,27000,28000,29000,30000,31000,32000,33000,34000,35000,36000,37000,38000,39000,40000,41000,42000,43000,44000,45000,46000,47000,48000,49000,50000,51000,52000,53000,54000,55000,56000,57000,58000,59000,60000,61000,62000,63000,64000,65000,66000,67000,68000,69000,70000,71000,72000,73000,74000,75000,76000,77000,78000,79000,80000,81000,82000,83000,84000,85000,86000,87000,88000,89000,90000,91000,92000,93000,94000,95000,96000,97000,98000,99000,100000,101000,102000,103000,104000,105000,106000,107000,108000,109000,110000,111000,112000,113000,114000,115000,116000,117000,118000,119000,120000,121000,122000,123000,124000,125000,126000,127000,128000,129000,130000,131000,132000,133000,134000,135000,136000,137000,138000,139000,140000,141000,142000,143000,144000,145000,146000,147000,148000,149000,150000,151000,152000,153000,154000,155000,156000,157000,158000,159000,160000,161000,162000,163000,164000,165000,166000,167000,168000,169000,170000,171000,172000,173000,174000,175000,176000,177000,178000,179000,180000,181000,182000,183000,184000,185000,186000,187000,188000,189000,190000,191000,192000,193000,194000,195000,196000,197000,198000,199000,200000,201000,202000,203000,204000,205000,206000,207000,208000,209000,210000,211000,212000,213000,214000,215000,216000,217000,218000,219000,220000,221000,222000,223000,224000,225000,226000,227000,228000,229000,230000,231000,232000,233000,234000,235000,236000,237000,238000,239000,240000],"max_outputs":1},"param_schema":[{"field":"duration_ms","label":"时长","component":"input","type":"integer","required":true,"min":30000,"max":240000,"step":1000,"default":60000},{"field":"music_input","label":"歌曲输入","component":"select","type":"string","enum":["description","lyrics"],"default":"description","for_modes":["music_song"]}],"supports_query":true},"key":"music-v5","lifecycle":"active","max_outputs":1,"modes":["music_song","music_instrumental"],"provider_model_id":"v5.0","requires_model_selection":false,"reviewed_at":"2026-10-29","source_url":"https://docs.volcengine.com/docs/Audiovideounderstandingandprocessing/Generatevocalsongs?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000006"},
{"slug":"volcengine-avatar","ordinal":0,"model":{"adapter_key":"volcengine_avatar","capability":"video.generate","display_name":"OmniHuman 1.5","execution":{"expected_max_ms":3600000,"limits":{"durations_ms":[1000,2000,3000,4000,5000,6000,7000,8000,9000,10000,11000,12000,13000,14000,15000,16000,17000,18000,19000,20000,21000,22000,23000,24000,25000,26000,27000,28000,29000,30000,31000,32000,33000,34000,35000,36000,37000,38000,39000,40000,41000,42000,43000,44000,45000,46000,47000,48000,49000,50000,51000,52000,53000,54000,55000,56000,57000,58000,59000,60000],"max_outputs":1,"roles":{"character_image":{"max_bytes":4999999,"max_count":1,"min_count":1,"types":["image"]},"driving_audio":{"max_count":1,"max_ms":59999,"min_count":1,"types":["audio"]}}},"param_schema":[{"field":"output_resolution","label":"分辨率","component":"select","type":"integer","enum":[720,1080],"default":1080},{"field":"pe_fast_mode","label":"快速模式","component":"switch","type":"boolean","default":false}],"supports_query":true},"key":"omnihuman-v15","lifecycle":"active","max_outputs":1,"modes":["avatar"],"provider_model_id":"jimeng_realman_avatar_picture_omni_v15","requires_model_selection":false,"reviewed_at":"2026-10-29","source_url":"https://docs.volcengine.com/docs/jimeng-ai/call-step3-video-generation?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000007"},
{"slug":"volcengine-motion","ordinal":0,"model":{"adapter_key":"volcengine_motion","capability":"video.generate","display_name":"动作模仿 2.0","execution":{"expected_max_ms":3600000,"limits":{"durations_ms":[1000,2000,3000,4000,5000,6000,7000,8000,9000,10000,11000,12000,13000,14000,15000,16000,17000,18000,19000,20000,21000,22000,23000,24000,25000,26000,27000,28000,29000,30000],"max_outputs":1,"roles":{"character_image":{"max_bytes":4699999,"max_count":1,"min_count":1,"types":["image"]},"driving_video":{"max_count":1,"max_ms":30000,"min_count":1,"types":["video"]}}},"param_schema":[{"field":"cut_result_first_second_switch","label":"裁剪首秒","component":"switch","type":"boolean","default":true}],"supports_query":true},"key":"dreamactor-m20","lifecycle":"active","max_outputs":1,"modes":["motion"],"provider_model_id":"jimeng_dreamactor_m20_gen_video","requires_model_selection":false,"reviewed_at":"2026-10-29","source_url":"https://docs.volcengine.com/docs/jimeng-ai/action-imitation-20-interface-documentation?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000008"},
{"slug":"volcengine-speech","ordinal":0,"model":{"adapter_key":"volcengine_speech","capability":"audio.generate","display_name":"豆包语音合成 2.0","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"speaker","label":"音色","component":"input","type":"string","required":true,"default":"zh_female_vv_uranus_bigtts"},{"field":"speech_rate","label":"语速","component":"input","type":"integer","min":-50,"max":100,"default":0},{"field":"loudness_rate","label":"音量","component":"input","type":"integer","min":-50,"max":100,"default":0}],"supports_query":false},"key":"speech-tts-20","lifecycle":"active","modes":["text2audio"],"provider_model_id":"seed-tts-2.0","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/doubao-voice/unidirectional-streaming-text-to-speech-http?lang=zh","metering_strategy":"character_count_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000005"},
{"slug":"volcengine-speech","ordinal":1,"model":{"adapter_key":"volcengine_speech","capability":"audio.generate","display_name":"Seed-Audio 1.0 · 全能配音","execution":{"expected_max_ms":300000,"limits":{"max_outputs":1,"durations_ms":[120000],"roles":{"reference_image":{"max_count":1,"types":["image"],"max_bytes":10000000},"reference_audio":{"max_count":3,"types":["audio"],"max_bytes":10000000,"max_ms":30000}}},"param_schema":[{"field":"speech_rate","label":"语速","component":"input","type":"integer","min":-50,"max":100,"default":0},{"field":"loudness_rate","label":"音量","component":"input","type":"integer","min":-50,"max":100,"default":0},{"field":"pitch_rate","label":"音调","component":"input","type":"integer","min":-12,"max":12,"default":0},{"field":"enable_subtitle","label":"生成字幕","component":"switch","type":"boolean","default":true}],"supports_query":false},"key":"speech-omni-10","lifecycle":"active","modes":["omni_audio"],"provider_model_id":"seed-audio-1.0","requires_model_selection":false,"reviewed_at":"2026-10-29","source_url":"https://docs.volcengine.com/docs/doubao-voice/audio-generation-http?lang=zh","metering_strategy":"original_duration_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000005"},
{"slug":"openai","ordinal":0,"model":{"adapter_key":"openai","capability":"text.generate","display_name":"GPT-6.1 Sol","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"openai-sol","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"gpt-6.1-sol","requires_model_selection":false,"reviewed_at":"2026-10-31","source_url":"https://developers.openai.com/api/docs/models","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":1,"model":{"adapter_key":"openai","capability":"text.generate","display_name":"GPT-6 Astra","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"openai-astra","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"gpt-6-astra","requires_model_selection":false,"reviewed_at":"2026-10-31","source_url":"https://developers.openai.com/api/docs/models","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":2,"model":{"adapter_key":"openai","capability":"text.generate","display_name":"GPT-6.1 Terra","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"openai-terra","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"gpt-6.1-terra","requires_model_selection":false,"reviewed_at":"2026-10-31","source_url":"https://developers.openai.com/api/docs/models","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":3,"model":{"adapter_key":"openai","capability":"text.generate","display_name":"GPT-6 Luna","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"openai-luna","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"gpt-6-luna","requires_model_selection":false,"reviewed_at":"2026-10-31","source_url":"https://developers.openai.com/api/docs/models","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":4,"model":{"adapter_key":"openai","capability":"image.generate","display_name":"GPT Image 2.5 Sunburst","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1024x1024","1536x1024","1024x1536"],"default":"1024x1024"},{"field":"quality","label":"画质","component":"select","type":"string","enum":["low","medium","high"],"default":"medium"}],"supports_query":false},"key":"openai-image-sunburst","lifecycle":"active","max_outputs":1,"modes":["text2image"],"provider_model_id":"gpt-image-2.5-sunburst","requires_model_selection":false,"reviewed_at":"2026-10-31","source_url":"https://developers.openai.com/api/reference/resources/images/methods/generate","metering_strategy":"image_token_buckets_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":5,"model":{"adapter_key":"openai","capability":"image.generate","display_name":"GPT Image 2.5 Flare","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1024x1024","1536x1024","1024x1536"],"default":"1024x1024"},{"field":"quality","label":"画质","component":"select","type":"string","enum":["low","medium","high"],"default":"medium"}],"supports_query":false},"key":"openai-image-flare","lifecycle":"active","max_outputs":1,"modes":["text2image"],"provider_model_id":"gpt-image-2.5-flare","requires_model_selection":false,"reviewed_at":"2026-10-31","source_url":"https://developers.openai.com/api/reference/resources/images/methods/generate","metering_strategy":"image_token_buckets_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":6,"model":{"adapter_key":"openai","capability":"text.generate","display_name":"GPT-6.2 Sol","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"openai-gpt-6.2-sol","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"gpt-6.2-sol","requires_model_selection":false,"reviewed_at":"2026-12-07","source_url":"https://developers.openai.com/api/docs/models/gpt-6.2-sol","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":7,"model":{"adapter_key":"openai","capability":"text.generate","display_name":"GPT-6.2 Astra","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"max_tokens","label":"最大输出 Token","component":"input","type":"integer","min":1,"max":32768,"default":4096}],"supports_query":false},"key":"openai-gpt-6.2-astra","lifecycle":"active","modes":["text_to_text"],"provider_model_id":"gpt-6.2-astra","requires_model_selection":false,"reviewed_at":"2026-12-07","source_url":"https://developers.openai.com/api/docs/models/gpt-6.2-astra","metering_strategy":"token_io_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":8,"model":{"adapter_key":"openai","capability":"image.generate","display_name":"GPT Image 2.6 Sunburst","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1024x1024","1536x1024","1024x1536"],"default":"1024x1024"},{"field":"quality","label":"画质","component":"select","type":"string","enum":["low","medium","high"],"default":"medium"}],"supports_query":false},"key":"openai-gpt-image-2.6-sunburst","lifecycle":"active","max_outputs":1,"modes":["text2image"],"provider_model_id":"gpt-image-2.6-sunburst","requires_model_selection":false,"reviewed_at":"2026-12-07","source_url":"https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst","metering_strategy":"image_token_buckets_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"openai","ordinal":9,"model":{"adapter_key":"openai","capability":"image.generate","display_name":"GPT Image 2.6 Flare","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1024x1024","1536x1024","1024x1536"],"default":"1024x1024"},{"field":"quality","label":"画质","component":"select","type":"string","enum":["low","medium","high"],"default":"medium"}],"supports_query":false},"key":"openai-gpt-image-2.6-flare","lifecycle":"active","max_outputs":1,"modes":["text2image"],"provider_model_id":"gpt-image-2.6-flare","requires_model_selection":false,"reviewed_at":"2026-12-07","source_url":"https://developers.openai.com/api/docs/models/gpt-image-2.6-flare","metering_strategy":"image_token_buckets_v1"},"preset_version_id":"6da07a11-0000-4000-8000-000000000009"},
{"slug":"volcengine-ark","ordinal":21,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 5.0 Pro","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image","image_layers"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"2K","for_modes":["text2image","image2image"]},{"field":"layer_size","label":"图层分辨率","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"1.5K","for_modes":["image_layers"]}],"supports_query":false},"key":"ark-image-pro-50","lifecycle":"active","max_outputs":1,"modes":["text2image","image2image","image_layers"],"provider_model_id":"doubao-seedream-5-0-pro-260628","requires_model_selection":false,"reviewed_at":"2026-11-03","source_url":"https://docs.volcengine.com/docs/ark/image-generation-api","metering_strategy":"image_pixels_tiers_v1"},"preset_version_id":"6da07a13-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":33,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 5.5","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":10,"reference_image":{"max_count":10,"types":["image"],"for_modes":["image2image","image_layers"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1K","1.5K","2K","2880x2880","3840x2160","2160x3840"],"default":"2K","for_modes":["text2image","image2image"]},{"field":"max_layers","label":"最大产物数","component":"input","type":"integer","min":2,"max":32,"default":8,"for_modes":["image_layers"]},{"field":"text_recognition","label":"识别文字样式","component":"switch","type":"boolean","default":false,"for_modes":["image_layers"]},{"field":"layer_size","label":"图层分辨率","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"1.5K","for_modes":["image_layers"]}],"supports_query":false},"key":"ark-image-55","lifecycle":"active","max_outputs":1,"modes":["text2image","image2image","image_layers"],"provider_model_id":"doubao-seedream-5-5-261028","requires_model_selection":false,"reviewed_at":"2026-12-09","source_url":"https://docs.volcengine.com/docs/ark/image-generation-api","metering_strategy":"image_pixels_tiers_v1"},"preset_version_id":"6da07a13-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":34,"preset_version_id":"6da07a13-0000-4000-8000-000000000001","model":{"adapter_key":"volcengine_ark","capability":"audio.generate","display_name":"Seed Audio 1.5","key":"ark-seed-audio-15","lifecycle":"active","modes":["text2audio","omni_audio","video_dubbing","video_translation","audio_separation"],"provider_model_id":"doubao-seed-audio-1-5-261128","requires_model_selection":false,"source_url":"https://docs.volcengine.com/docs/ark/generate-audio-api","reviewed_at":"2026-12-09","metering_strategy":"ark_audio_duration_v1","execution":{"expected_max_ms":900000,"limits":{"max_outputs":1,"roles":{"reference_audio":{"types":["audio"],"for_modes":["omni_audio","video_dubbing"],"max_count":6},"reference_image":{"types":["image"],"for_modes":["omni_audio"],"max_count":1},"reference_video":{"types":["video"],"for_modes":["video_dubbing"],"max_count":1},"dubbing_video":{"types":["video"],"for_modes":["video_translation"],"max_count":1},"separate_audio":{"types":["audio"],"for_modes":["audio_separation"],"max_count":1}}},"param_schema":[{"field":"target_duration_ms","label":"目标音频时长（毫秒）","component":"input","type":"integer","min":1000,"max":360000,"step":1000,"default":10000,"for_modes":["text2audio","omni_audio"]},{"field":"output_format","label":"音频格式","component":"select","type":"string","enum":["wav","mp3"],"default":"wav"},{"field":"expected_tracks","label":"预计输出音轨数","component":"input","type":"integer","min":1,"max":6,"default":1,"for_modes":["audio_separation"]},{"field":"target_language","label":"目标语种","component":"select","type":"string","enum":["zh","en","ja","ko","de","fr","pt-BR","th","id","vi","ms","fil","it","ru","nl","pl","tr","sv","es-ES","es-MX","ar","pt-PT","fi","da","no","cs","hu","el","ro","hi"],"default":"en","for_modes":["video_translation"]},{"field":"include_subtitles","label":"同时生成字幕","component":"switch","type":"boolean","default":false,"for_modes":["text2audio","omni_audio","video_dubbing","video_translation"]}],"supports_query":false}}},
{"slug":"volcengine-ark","ordinal":22,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 5.0 Flash","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image","image_layers"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"2K","for_modes":["text2image","image2image"]},{"field":"layer_size","label":"图层分辨率","component":"select","type":"string","enum":["1K","1.5K","2K"],"default":"1.5K","for_modes":["image_layers"]}],"supports_query":false},"key":"ark-image-flash-50","lifecycle":"active","max_outputs":1,"modes":["text2image","image2image","image_layers"],"provider_model_id":"doubao-seedream-5-0-flash-260915","requires_model_selection":false,"reviewed_at":"2026-11-03","source_url":"https://docs.volcengine.com/docs/ark/image-generation-api","metering_strategy":"image_pixels_tiers_v1"},"preset_version_id":"6da07a13-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":25,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 4.0","execution":{"expected_max_ms":120000,"limits":{"max_outputs":8,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["2K","4K"],"default":"2K"}],"supports_query":false},"key":"ark-image-40","lifecycle":"sunsetting","max_outputs":8,"modes":["text2image","image2image"],"provider_model_id":"doubao-seedream-4-0-250828","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"image_pixels_tiers_v1"},"preset_version_id":"6da07a13-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":27,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"_total_videos":3,"reference_video":{"max_count":3,"types":["video"],"for_modes":["omni_reference"]},"_total_audios":3,"reference_audio":{"max_count":3,"types":["audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p","1080p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"}],"supports_query":true},"key":"ark-video","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-260128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a13-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":28,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0 Fast","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"_total_videos":3,"reference_video":{"max_count":3,"types":["video"],"for_modes":["omni_reference"]},"_total_audios":3,"reference_audio":{"max_count":3,"types":["audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"}],"supports_query":true},"key":"ark-video-fast","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-fast-260128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a13-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":29,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0 Mini","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"_total_videos":3,"reference_video":{"max_count":3,"types":["video"],"for_modes":["omni_reference"]},"_total_audios":3,"reference_audio":{"max_count":3,"types":["audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"}],"supports_query":true},"key":"ark-video-mini","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-mini-260615","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a13-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":23,"model":{"adapter_key":"volcengine_ark","capability":"image.generate","display_name":"Seedream 5.0 Lite","execution":{"expected_max_ms":120000,"limits":{"max_outputs":1,"roles":{"_total_images":8,"reference_image":{"max_count":8,"types":["image"],"for_modes":["image2image"]},"subject":{"max_count":8,"types":["image"],"for_modes":["image2image"]}}},"param_schema":[{"field":"size","label":"图像尺寸","component":"select","type":"string","enum":["2K","4K"],"default":"2K"}],"supports_query":false},"key":"ark-image-lite-50","lifecycle":"retired","max_outputs":1,"modes":["text2image","image2image"],"provider_model_id":"doubao-seedream-5-0-260128","requires_model_selection":false,"reviewed_at":"2026-12-09","source_url":"https://docs.volcengine.com/docs/ark/model-deprecation-notice?lang=zh","metering_strategy":"unverified_metering_v1"},"preset_version_id":"6da07a14-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":35,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.6","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":30,"_total_videos":10,"_total_audios":10,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":30,"types":["image"],"for_modes":["omni_reference","video_edit","video_extend"]},"reference_video":{"max_count":10,"types":["video"],"for_modes":["omni_reference","video_edit","video_extend"]},"reference_audio":{"max_count":10,"types":["audio"],"for_modes":["omni_reference","video_edit","video_extend"]},"subject":{"max_count":30,"types":["image","video","audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":30000,"step":1000,"default":5000,"for_modes":["text2video","image2video","omni_reference","video_extend"]},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["720p","1080p","4k"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","for_modes":["text2video","omni_reference"],"enum":["16:9","9:16","1:1","4:3","3:4","21:9"],"default":"16:9"},{"field":"generate_audio","label":"生成声音","component":"switch","type":"boolean","default":true},{"field":"watermark","label":"视频水印","component":"switch","type":"boolean","default":false}],"supports_query":true},"key":"ark-video-26","lifecycle":"active","modes":["text2video","image2video","omni_reference","video_edit","video_extend"],"provider_model_id":"doubao-seedance-2-6-261215","requires_model_selection":false,"reviewed_at":"2026-12-22","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a14-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":26,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.5","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":30,"_total_videos":10,"_total_audios":10,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":30,"types":["image"],"for_modes":["omni_reference","video_edit","video_extend"]},"reference_video":{"max_count":10,"types":["video"],"for_modes":["omni_reference","video_edit","video_extend"]},"reference_audio":{"max_count":10,"types":["audio"],"for_modes":["omni_reference","video_edit","video_extend"]},"subject":{"max_count":30,"types":["image","video","audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":30000,"step":1000,"default":5000,"for_modes":["text2video","image2video","omni_reference","video_extend"]},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p","1080p","4k"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","for_modes":["text2video","omni_reference"],"enum":["16:9","9:16","1:1","4:3","3:4","21:9"],"default":"16:9"},{"field":"generate_audio","label":"生成声音","component":"switch","type":"boolean","default":true},{"field":"watermark","label":"视频水印","component":"switch","type":"boolean","default":false}],"supports_query":true},"key":"ark-video-25","lifecycle":"active","modes":["text2video","image2video","omni_reference","video_edit","video_extend"],"provider_model_id":"doubao-seedance-2-5-260628","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a14-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":27,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"_total_videos":3,"reference_video":{"max_count":3,"types":["video"],"for_modes":["omni_reference"]},"_total_audios":3,"reference_audio":{"max_count":3,"types":["audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p","1080p","4k"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"},{"field":"generate_audio","label":"生成声音","component":"switch","type":"boolean","default":true},{"field":"watermark","label":"视频水印","component":"switch","type":"boolean","default":false}],"supports_query":true},"key":"ark-video","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-260128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a14-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":28,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0 Fast","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"_total_videos":3,"reference_video":{"max_count":3,"types":["video"],"for_modes":["omni_reference"]},"_total_audios":3,"reference_audio":{"max_count":3,"types":["audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"},{"field":"generate_audio","label":"生成声音","component":"switch","type":"boolean","default":true},{"field":"watermark","label":"视频水印","component":"switch","type":"boolean","default":false}],"supports_query":true},"key":"ark-video-fast","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-fast-260128","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a14-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":29,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.0 Mini","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":9,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"subject":{"max_count":9,"types":["image"],"for_modes":["omni_reference"]},"_total_videos":3,"reference_video":{"max_count":3,"types":["video"],"for_modes":["omni_reference"]},"_total_audios":3,"reference_audio":{"max_count":3,"types":["audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":15000,"step":1000,"default":5000},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","enum":["16:9","9:16","1:1"],"default":"16:9"},{"field":"generate_audio","label":"生成声音","component":"switch","type":"boolean","default":true},{"field":"watermark","label":"视频水印","component":"switch","type":"boolean","default":false}],"supports_query":true},"key":"ark-video-mini","lifecycle":"active","modes":["text2video","image2video","omni_reference"],"provider_model_id":"doubao-seedance-2-0-mini-260615","requires_model_selection":false,"reviewed_at":"2026-10-28","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a14-0000-4000-8000-000000000001"},
{"slug":"volcengine-ark","ordinal":32,"model":{"adapter_key":"volcengine_ark","capability":"video.generate","display_name":"Seedance 2.5 Flash","execution":{"expected_max_ms":600000,"limits":{"max_outputs":1,"roles":{"_total_images":10,"_total_videos":5,"_total_audios":5,"first_frame":{"max_count":1,"min_count":1,"types":["image"],"for_modes":["image2video"]},"last_frame":{"max_count":1,"types":["image"],"for_modes":["image2video"]},"reference_image":{"max_count":10,"types":["image"],"for_modes":["omni_reference","video_edit","video_extend"]},"reference_video":{"max_count":5,"types":["video"],"for_modes":["omni_reference","video_edit","video_extend"]},"reference_audio":{"max_count":5,"types":["audio"],"for_modes":["omni_reference","video_edit","video_extend"]},"subject":{"max_count":10,"types":["image","video","audio"],"for_modes":["omni_reference"]}}},"param_schema":[{"field":"duration_ms","label":"视频时长（毫秒）","component":"input","type":"integer","min":4000,"max":30000,"step":1000,"default":5000,"for_modes":["text2video","image2video","omni_reference","video_extend"]},{"field":"resolution","label":"分辨率","component":"select","type":"string","enum":["480p","720p"],"default":"720p"},{"field":"aspect_ratio","label":"画面比例","component":"select","type":"string","for_modes":["text2video","omni_reference"],"enum":["16:9","9:16","1:1","4:3","3:4","21:9"],"default":"16:9"},{"field":"generate_audio","label":"生成声音","component":"switch","type":"boolean","default":true},{"field":"watermark","label":"视频水印","component":"switch","type":"boolean","default":false}],"supports_query":true},"key":"ark-video-25-flash","lifecycle":"active","modes":["text2video","image2video","omni_reference","video_edit","video_extend"],"provider_model_id":"doubao-seedance-2-5-flash-261115","requires_model_selection":false,"reviewed_at":"2026-11-27","source_url":"https://docs.volcengine.com/docs/ark/model-list?lang=zh","metering_strategy":"seedance_video_tokens_v1"},"preset_version_id":"6da07a14-0000-4000-8000-000000000001"}
]
$model_presets$::jsonb)
), version_copies AS (
    SELECT value AS copy FROM jsonb_array_elements(
$model_preset_version_copies$
[
  {"slug":"volcengine-ark","source_preset_version_id":"6da07a11-0000-4000-8000-000000000001","preset_version_id":"6da07a12-0000-4000-8000-000000000001","param_schemas":{}},
  {"slug":"volcengine-ark","source_preset_version_id":"6da07a11-0000-4000-8000-000000000001","preset_version_id":"6da07a13-0000-4000-8000-000000000001","param_schemas":{}},
  {"slug":"volcengine-ark","source_preset_version_id":"6da07a13-0000-4000-8000-000000000001","preset_version_id":"6da07a14-0000-4000-8000-000000000001","param_schemas":{}},
  {"slug":"volcengine-speech","source_preset_version_id":"6da07a11-0000-4000-8000-000000000005","preset_version_id":"6da07a12-0000-4000-8000-000000000005","param_schemas":{}}
]
$model_preset_version_copies$::jsonb)
), versioned_models AS (
    SELECT entry FROM models
    UNION ALL
    -- A new version reuses unchanged rows and can provide explicit model rows or parameter schemas.
    SELECT jsonb_set(
               CASE WHEN (copy->'param_schemas') ? (entry->'model'->>'key')
                    THEN jsonb_set(entry,'{model,execution,param_schema}',copy->'param_schemas'->(entry->'model'->>'key'))
                    ELSE entry END,
               '{preset_version_id}',copy->'preset_version_id'
           )
    FROM version_copies JOIN versioned_models AS inherited ON entry->>'slug'=copy->>'slug'
                                   AND entry->>'preset_version_id'=copy->>'source_preset_version_id'
    WHERE NOT EXISTS (
        SELECT 1 FROM models AS explicit
        WHERE explicit.entry->>'preset_version_id'=copy->>'preset_version_id'
          AND explicit.entry->'model'->>'key'=inherited.entry->'model'->>'key'
    )
)
INSERT INTO catalog.model_preset(preset_version_id,model_key,ordinal,payload,content_hash)
SELECT version.id, entry->'model'->>'key',(entry->>'ordinal')::integer,entry->'model',encode(sha256(convert_to((entry->'model')::text,'UTF8')),'hex')
FROM versioned_models
JOIN catalog.provider_preset preset ON preset.slug=entry->>'slug' AND preset.origin='builtin'
JOIN catalog.provider_preset_version version ON version.preset_id=preset.id AND version.id=(entry->>'preset_version_id')::uuid
ON CONFLICT (preset_version_id,model_key) DO UPDATE
SET ordinal=EXCLUDED.ordinal,payload=EXCLUDED.payload,content_hash=EXCLUDED.content_hash;

-- CFETS CNY central parity, 2026-11-27. Freeze this reference in newly issued
-- prices and preserve the supplier's original USD rate separately.
INSERT INTO catalog.currency_conversion_reference(currency, observed_on, rate_to_cny, source_url)
VALUES ('USD', DATE '2026-11-27', 6.7075, 'https://www.chinamoney.org.cn/english/bmkcpr/index.html?tab=2')
ON CONFLICT (currency, observed_on) DO UPDATE
SET rate_to_cny=EXCLUDED.rate_to_cny,source_url=EXCLUDED.source_url;

-- Built-in public pricing references. Apply after schema.sql as the schema owner.
-- This seed contains no connection, credential, account pricing, or release data.
WITH sources AS (
    SELECT 'https://docs.volcengine.com/docs/ark/model-pricing'::text AS ark,
           'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'::text AS deepseek,
           'https://developers.openai.com/api/docs/pricing'::text AS openai
), presets(adapter_key, provider_model_id, currency, source_url, reference_lines, unit, rule, executable_until) AS (
    SELECT 'volcengine_ark', 'doubao-seedream-5-0-flash-260915', 'CNY', ark,
           ARRAY['生成图片及图层 ¥0.12 / 张', '参考图片免费'], NULL::text, NULL::jsonb, NULL::date FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedream-4-0-250828', 'CNY', ark,
           ARRAY['成功生成的图片 ¥0.20 / 张', '参考图片免费'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedream-5-5-261028', 'CNY', ark,
           ARRAY['输出图按像素计费：≤261 万 ¥0.13 / 张；≤463 万 ¥0.23 / 张；≤830 万 ¥0.52 / 张',
                 '每张输入参考图 ¥0.05'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedream-5-0-pro-260628', 'CNY', ark,
           ARRAY['按输出像素计费：≤261 万像素 ¥0.30 / 张，>261 万 ¥0.60 / 张',
                 '图层拆分：两档分别为 ¥0.15 和 ¥0.30 / 层',
                 '参考图片：首张免费，从第 2 张起 ¥0.02 / 张'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seed-audio-1-5-261128', 'CNY', ark,
           ARRAY['原始音频时长：音频生成 ¥1 / 分钟，视频配音 ¥6 / 分钟，翻配 ¥4 / 分钟，分轨 ¥0.35 / 分钟 / 轨'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedance-2-0-mini-260615', 'CNY', ark,
           ARRAY['480p / 720p，每百万视频 Token：无视频参考 ¥23，有视频参考 ¥14'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedance-2-0-fast-260128', 'CNY', ark,
           ARRAY['480p / 720p，每百万视频 Token：无视频参考 ¥37，有视频参考 ¥22'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedance-2-0-260128', 'CNY', ark,
           ARRAY['每百万视频 Token（无视频参考 / 有视频参考）',
                 '480p / 720p：¥46 / ¥28；1080p：¥51 / ¥31；4K：¥26 / ¥16'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedance-2-6-261215', 'CNY', 'https://docs.volcengine.com/docs/ark/model-pricing',
           ARRAY['正式生成，每百万视频 Token（无视频参考 / 有视频参考）',
                 '720p：¥70 / ¥42；1080p：¥77 / ¥46；4K：¥31 / ¥19'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedance-2-5-260628', 'CNY', ark,
           ARRAY['正式生成，每百万视频 Token（无视频参考 / 有视频参考）',
                 '480p / 720p：¥70 / ¥42；1080p：¥77 / ¥46；4K：¥31 / ¥19', 'Draft 样片与正式生成分开计费'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seedance-2-5-flash-261115', 'CNY', ark,
           ARRAY['480p / 720p，每百万视频 Token：无视频参考 ¥46，有视频参考 ¥28'], NULL, NULL, NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seed-2-1-lite-260915', 'CNY', ark,
           ARRAY['每百万 Token：文本输入 ¥0.80、缓存命中 ¥0.16、输出 ¥2.70',
                 '音频输入 ¥12、缓存命中 ¥2.40；缓存存储 ¥0.017 / 百万 Token / 小时'], 'per_1k_tokens',
           '{"input_micros_per_1k":800,"cached_input_micros_per_1k":160,"output_micros_per_1k":2700}', NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', 'doubao-seed-2-1-pro-260915', 'CNY', ark,
           ARRAY['每百万 Token：输入 ¥6、缓存命中 ¥1.20、输出 ¥30',
                 '缓存存储 ¥0.017 / 百万 Token / 小时'], 'per_1k_tokens',
           '{"input_micros_per_1k":6000,"cached_input_micros_per_1k":1200,"output_micros_per_1k":30000}', NULL FROM sources
    UNION ALL SELECT 'volcengine_ark', tariff.model_id, 'CNY', ark,
           ARRAY[format('常规在线推理，每百万 Token：非音频输入 ¥%s、输出 ¥%s', tariff.input, tariff.output)],
           'per_1k_tokens', jsonb_strip_nulls(jsonb_build_object(
             'input_micros_per_1k', (tariff.input * 1000)::bigint,
             'cached_input_micros_per_1k', (tariff.cached * 1000)::bigint,
             'output_micros_per_1k', (tariff.output * 1000)::bigint)), NULL
           FROM sources CROSS JOIN (VALUES
             ('doubao-seed-2-1-pro-260628', 6.00, 1.20, 30.00),
             ('doubao-seed-evolving', 6.00, 1.20, 30.00),
             ('doubao-seed-2-1-turbo-260628', 3.00, 0.60, 15.00),
             ('doubao-seed-translation-250915', 1.20, NULL, 3.60),
             ('kimi-k3-1-pro-261024', 13.00, 1.30, 68.00),
             ('deepseek-v4-pro-ga-260813', 9.00, 0.30, 27.00),
             ('deepseek-v4-flash-ga-260731', 3.00, 0.10, 9.00)
           ) tariff(model_id,input,cached,output)
    UNION ALL SELECT 'volcengine_speech', 'seed-tts-2.0', 'CNY',
           'https://docs.volcengine.com/docs/doubao-voice/billing-instructions?lang=zh',
           ARRAY['2026-11-09 核验：按调用后付费，语音合成2.0 ¥3 / 万字符',
                 '字符含空格、回车和标点；最终以终态 usage.text_words 计量，不按UTF-8字节或千字符块取整'],
           'per_1k_chars', '{"pricing_strategy":"character_count_v1","base_micros":300000}'::jsonb, NULL FROM sources
    UNION ALL SELECT 'volcengine_speech', 'seed-audio-1.0', 'CNY',
           'https://docs.volcengine.com/docs/doubao-voice/billing-instructions?lang=zh',
           ARRAY['2026-11-09 核验：按调用后付费，音频生成1.0 ¥1 / 分钟',
                 '最终按 original_duration 原始时长精确换算；变速后 duration 不影响价格',
                 '单次最多120秒；确认按最高量预留，不将最高量冒充预计实耗'],
           'per_second', '{"pricing_strategy":"original_duration_v1","base_micros":1000000,"unit_quantity":60}'::jsonb, NULL FROM sources
    UNION ALL SELECT 'deepseek', 'deepseek-flash', 'CNY', deepseek,
           ARRAY['每百万 Token（未命中输入 / 命中输入 / 输出）',
                 '高峰 ¥2 / ¥0.04 / ¥8；空闲 ¥1 / ¥0.02 / ¥4'], 'per_1k_tokens',
           '{"input_micros_per_1k":2000,"cached_input_micros_per_1k":40,"output_micros_per_1k":8000,"time_pricing":"deepseek_cn_through_2027"}', DATE '2028-01-01' FROM sources
    UNION ALL SELECT 'deepseek', 'deepseek-v4-pro', 'CNY', deepseek,
           ARRAY['每百万 Token（未命中输入 / 命中输入 / 输出）',
                 '高峰 ¥9 / ¥0.30 / ¥27；空闲 ¥4.50 / ¥0.15 / ¥13.50'], 'per_1k_tokens',
           '{"input_micros_per_1k":9000,"cached_input_micros_per_1k":300,"output_micros_per_1k":27000,"time_pricing":"deepseek_cn_through_2027"}', DATE '2028-01-01' FROM sources
    UNION ALL SELECT 'openai', id, 'USD', openai,
           ARRAY['标准档，每百万 Token：文本输入 $5、图片输入 $8、图片输出 $30',
                 '缓存输入：文本 $1.25、图片 $2'], NULL, NULL, NULL
           FROM sources CROSS JOIN (VALUES ('gpt-image-2.6-flare'), ('gpt-image-2.6-sunburst'), ('gpt-image-2.5-flare'), ('gpt-image-2.5-sunburst')) AS image(id)
    UNION ALL SELECT 'openai', id, 'USD', openai,
           ARRAY['标准短上下文，每百万 Token（输入 / 缓存命中 / 输出）', rates,
                 CASE id
                     WHEN 'gpt-6.2-astra' THEN '超过 272K 输入：$16 / $0.80 / $60；缓存写入及其他服务档另计'
                     WHEN 'gpt-6.2-sol' THEN '超过 272K 输入：$4 / $0.20 / $15；缓存写入及其他服务档另计'
                     ELSE '长上下文、缓存写入和其他服务档另计' END], NULL, NULL, NULL
           FROM sources CROSS JOIN (VALUES
             ('gpt-6.2-astra', '$8 / $0.40 / $40'),
             ('gpt-6.2-sol', '$2 / $0.10 / $10'),
             ('gpt-6.1-sol', '$2 / $0.10 / $10'),
             ('gpt-6.1-terra', '$1 / $0.05 / $5'),
             ('gpt-6-luna', '$0.10 / $0.01 / $0.50'),
             ('gpt-6-astra', '$10 / $1 / $50')) AS chat(id, rates)
)
INSERT INTO catalog.model_price_preset (adapter_key, provider_model_id, currency, source_url, reference_lines, unit, rule, executable_until)
SELECT adapter_key, provider_model_id, currency, source_url, to_jsonb(reference_lines), unit, rule, executable_until FROM presets
ON CONFLICT (adapter_key, provider_model_id) DO UPDATE
SET currency=EXCLUDED.currency, source_url=EXCLUDED.source_url, reference_lines=EXCLUDED.reference_lines,
    unit=EXCLUDED.unit, rule=EXCLUDED.rule, executable_until=EXCLUDED.executable_until;

-- Supplier directory snapshots keyed by exact upstream ID, observed 2026-11-27.
-- Preserve official dimensions in official_price. Only compatible standard text
-- rates fill onboarding prices; layered and modality prices stay in the snapshot.
WITH gateway_tariffs AS (
    SELECT value AS entry FROM jsonb_array_elements($gateway_prices$
[
{"adapter":"openrouter","model":"anthropic/claude-haiku-5.5","reference":"官方目录每百万 Token 基准：输入 $0.1、输出 $0.5","pricing":{"prompt":"0.0000001","completion":"0.0000005","web_search":"0.01","input_cache_read":"0.00000001","input_cache_write":"0.000000125","input_cache_write_1h":"0.0000002","overrides":[{"min_prompt_tokens":100000,"prompt":"0.0000005","completion":"0.0000025","input_cache_read":"0.00000005","input_cache_write":"0.000000625","input_cache_write_1h":"0.000001"}]}},
{"adapter":"openrouter","model":"anthropic/claude-opus-4.6","reference":"官方目录每百万 Token 基准：输入 $5、输出 $25","pricing":{"prompt":"0.000005","completion":"0.000025","web_search":"0.01","input_cache_read":"0.0000005","input_cache_write":"0.00000625","input_cache_write_1h":"0.00001"},"rule":{"input_micros_per_1k":5000,"output_micros_per_1k":25000,"cached_input_micros_per_1k":500}},
{"adapter":"openrouter","model":"anthropic/claude-opus-5.5","reference":"官方目录每百万 Token 基准：输入 $4、输出 $20","pricing":{"prompt":"0.000004","completion":"0.00002","web_search":"0.01","input_cache_read":"0.0000002","input_cache_write":"0.000005","input_cache_write_1h":"0.000008"},"rule":{"input_micros_per_1k":4000,"output_micros_per_1k":20000,"cached_input_micros_per_1k":200}},
{"adapter":"openrouter","model":"anthropic/claude-sonnet-4.6","reference":"官方目录每百万 Token 基准：输入 $3、输出 $15","pricing":{"prompt":"0.000003","completion":"0.000015","web_search":"0.01","input_cache_read":"0.0000003","input_cache_write":"0.00000375","input_cache_write_1h":"0.000006"},"rule":{"input_micros_per_1k":3000,"output_micros_per_1k":15000,"cached_input_micros_per_1k":300}},
{"adapter":"openrouter","model":"anthropic/claude-sonnet-5.5","reference":"官方目录每百万 Token 基准：输入 $2、输出 $10","pricing":{"prompt":"0.000002","completion":"0.00001","web_search":"0.01","input_cache_read":"0.0000001","input_cache_write":"0.0000025","input_cache_write_1h":"0.000004"},"rule":{"input_micros_per_1k":2000,"output_micros_per_1k":10000,"cached_input_micros_per_1k":100}},
{"adapter":"openrouter","model":"google/gemini-2.5-flash","reference":"官方目录每百万 Token 基准：输入 $0.3、输出 $2.5","pricing":{"prompt":"0.0000003","completion":"0.0000025","image":"0.0000003","audio":"0.000001","input_audio_cache":"0.0000001","web_search":"0.014","internal_reasoning":"0.0000025","input_cache_read":"0.00000003","input_cache_write":"0.0000000833333333333333"}},
{"adapter":"openrouter","model":"google/gemini-2.5-pro","reference":"官方目录每百万 Token 基准：输入 $1.25、输出 $10","pricing":{"prompt":"0.00000125","completion":"0.00001","image":"0.00000125","audio":"0.00000125","input_audio_cache":"0.000000125","web_search":"0.014","internal_reasoning":"0.00001","input_cache_read":"0.000000125","input_cache_write":"0.000000375","overrides":[{"min_prompt_tokens":200000,"prompt":"0.0000025","completion":"0.000015","audio":"0.0000025","input_audio_cache":"0.00000025","input_cache_read":"0.00000025"}]}},
{"adapter":"openrouter","model":"google/gemini-3.1-flash-image","reference":"供应商模型目录中的多模态计价","pricing":{"prompt":"0.0000005","completion":"0.000003","image_output":"0.00006","web_search":"0.014"}},
{"adapter":"openrouter","model":"google/gemini-3.7-flash","reference":"官方目录每百万 Token 基准：输入 $0.75、输出 $3.75","pricing":{"prompt":"0.00000075","completion":"0.00000375","image":"0.00000075","audio":"0.00000075","input_audio_cache":"0.000000075","web_search":"0.014","internal_reasoning":"0.00000375","input_cache_read":"0.000000075","input_cache_write":"0.0000000416666666666667"}},
{"adapter":"openrouter","model":"google/gemini-3.8-flash","reference":"官方目录每百万 Token 基准：输入 $0.825、输出 $4.125","pricing":{"prompt":"0.000000825","completion":"0.000004125","image":"0.000000825","audio":"0.000000825","input_audio_cache":"0.0000000825","web_search":"0.014","internal_reasoning":"0.000004125","input_cache_read":"0.0000000825","input_cache_write":"0.0000000416666666666667"}},
{"adapter":"openrouter","model":"google/gemini-4-argon","reference":"官方目录每百万 Token 基准：输入 $2、输出 $10","pricing":{"prompt":"0.000002","completion":"0.00001","image":"0.000002","audio":"0.000002","input_audio_cache":"0.0000001","web_search":"0.014","internal_reasoning":"0.00001","input_cache_read":"0.0000001","input_cache_write":"0.0000001875"}},
{"adapter":"openrouter","model":"openai/gpt-4o","reference":"官方目录每百万 Token 基准：输入 $2.5、输出 $10","pricing":{"prompt":"0.0000025","completion":"0.00001","input_cache_read":"0.00000125"},"rule":{"input_micros_per_1k":2500,"output_micros_per_1k":10000,"cached_input_micros_per_1k":1250}},
{"adapter":"openrouter","model":"openai/gpt-5.4","reference":"官方目录每百万 Token 基准：输入 $2.5、输出 $15","pricing":{"prompt":"0.0000025","completion":"0.000015","web_search":"0.01","input_cache_read":"0.00000025","overrides":[{"min_prompt_tokens":272000,"prompt":"0.000005","completion":"0.0000225","input_cache_read":"0.0000005"}]}},
{"adapter":"openrouter","model":"openai/gpt-6.1-sol","reference":"官方目录每百万 Token 基准：输入 $2、输出 $10","pricing":{"prompt":"0.000002","completion":"0.00001","web_search":"0.01","input_cache_read":"0.0000001","input_cache_write":"0.0000025","overrides":[{"min_prompt_tokens":272000,"prompt":"0.000004","completion":"0.000015","input_cache_read":"0.0000002","input_cache_write":"0.000005"}]}},
{"adapter":"openrouter","model":"openai/gpt-6.1-terra","reference":"官方目录每百万 Token 基准：输入 $1、输出 $5","pricing":{"prompt":"0.000001","completion":"0.000005","web_search":"0.01","input_cache_read":"0.00000005","input_cache_write":"0.00000125","overrides":[{"min_prompt_tokens":272000,"prompt":"0.000002","completion":"0.0000075","input_cache_read":"0.0000001","input_cache_write":"0.0000025"}]}},
{"adapter":"openrouter","model":"openai/gpt-image-2","reference":"供应商模型目录中的多模态计价","source_url":"https://openrouter.ai/api/v1/models?output_modalities=image","pricing":{"prompt":"0.000008","completion":"0.000008","image_output":"0.00003","web_search":"0.01","input_cache_read":"0.000002"}},
{"adapter":"openrouter","model":"openai/o3","reference":"官方目录每百万 Token 基准：输入 $2、输出 $8","pricing":{"prompt":"0.000002","completion":"0.000008","web_search":"0.01","input_cache_read":"0.0000005"},"rule":{"input_micros_per_1k":2000,"output_micros_per_1k":8000,"cached_input_micros_per_1k":500}},
{"adapter":"openrouter","model":"openai/o3-pro","reference":"官方目录每百万 Token 基准：输入 $20、输出 $80","pricing":{"prompt":"0.00002","completion":"0.00008","web_search":"0.01"},"rule":{"input_micros_per_1k":20000,"output_micros_per_1k":80000}},
{"adapter":"openrouter","model":"x-ai/grok-4.20","reference":"官方目录每百万 Token 基准：输入 $1.25、输出 $2.5","pricing":{"prompt":"0.00000125","completion":"0.0000025","web_search":"0.005","input_cache_read":"0.0000002","overrides":[{"min_prompt_tokens":200000,"prompt":"0.0000025","completion":"0.000005","input_cache_read":"0.0000004"}]}},
{"adapter":"openrouter","model":"x-ai/grok-4.3","reference":"官方目录每百万 Token 基准：输入 $1.25、输出 $2.5","pricing":{"prompt":"0.00000125","completion":"0.0000025","web_search":"0.005","input_cache_read":"0.0000002","overrides":[{"min_prompt_tokens":200000,"prompt":"0.0000025","completion":"0.000005","input_cache_read":"0.0000004"}]}},
{"adapter":"openrouter","model":"x-ai/grok-4.5","reference":"官方目录每百万 Token 基准：输入 $2、输出 $6","pricing":{"prompt":"0.000002","completion":"0.000006","web_search":"0.005","input_cache_read":"0.0000003","overrides":[{"min_prompt_tokens":200000,"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.0000006"}]}},
{"adapter":"openrouter","model":"x-ai/grok-4.6","reference":"官方目录每百万 Token 基准：输入 $2、输出 $6","pricing":{"prompt":"0.000002","completion":"0.000006","web_search":"0.005","input_cache_read":"0.0000005","overrides":[{"min_prompt_tokens":200000,"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.000001"}]}},
{"adapter":"openrouter","model":"x-ai/grok-4.7","reference":"官方目录每百万 Token 基准：输入 $2、输出 $6","pricing":{"prompt":"0.000002","completion":"0.000006","web_search":"0.005","input_cache_read":"0.0000005","overrides":[{"min_prompt_tokens":200000,"prompt":"0.000004","completion":"0.000012","input_cache_read":"0.000001"}]}}
]
$gateway_prices$::jsonb)
)
INSERT INTO catalog.model_price_preset
    (adapter_key,provider_model_id,currency,source_url,reference_lines,official_price,official_price_observed_on,unit,rule)
SELECT entry->>'adapter',entry->>'model','USD',
       COALESCE(entry->>'source_url', CASE entry->>'adapter' WHEN 'openrouter' THEN 'https://openrouter.ai/api/v1/models'
                              END),
       jsonb_build_array(entry->>'reference'),entry->'pricing',DATE '2026-11-27',
       CASE WHEN entry->'rule' IS NOT NULL THEN 'per_1k_tokens' END,entry->'rule'
FROM gateway_tariffs
ON CONFLICT (adapter_key,provider_model_id) DO UPDATE
SET currency=EXCLUDED.currency,source_url=EXCLUDED.source_url,reference_lines=EXCLUDED.reference_lines,
    official_price=EXCLUDED.official_price,official_price_observed_on=EXCLUDED.official_price_observed_on,
    unit=EXCLUDED.unit,rule=EXCLUDED.rule,executable_until=NULL;

-- Official conditions that are preserved for review even where the runtime has
-- no matching meter. Monetary values use the currency declared in each row.
UPDATE catalog.model_price_preset p
SET official_price=details.pricing, official_price_observed_on=CASE
    WHEN details.adapter_key='openai' AND details.model_id IN ('gpt-6.2-astra','gpt-6.2-sol','gpt-image-2.6-sunburst','gpt-image-2.6-flare') THEN DATE '2026-12-07'
    ELSE DATE '2026-11-27' END
FROM (VALUES
    ('volcengine_ark','doubao-seedream-5-0-pro-260628',
     '{"output_image":{"max_pixels":2610000,"at_or_below":0.30,"above":0.60},"output_layer":{"max_pixels":2610000,"at_or_below":0.15,"above":0.30},"reference_image":{"first":0,"additional":0.02}}'::jsonb),
    ('volcengine_ark','doubao-seed-2-1-lite-260915',
     '{"per_million_tokens":{"input_text":0.80,"input_audio":12,"cache_read_text":0.16,"cache_read_audio":2.40,"output":2.70},"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('volcengine_ark','doubao-seed-2-1-pro-260915',
     '{"per_million_tokens":{"input":6,"cache_read":1.20,"output":30},"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('deepseek','deepseek-flash',
     '{"per_million_tokens":{"peak":{"input":2,"cache_read":0.04,"output":8},"off_peak":{"input":1,"cache_read":0.02,"output":4}},"schedule":"deepseek_cn_through_2027"}'::jsonb),
    ('deepseek','deepseek-v4-pro',
     '{"per_million_tokens":{"peak":{"input":9,"cache_read":0.30,"output":27},"off_peak":{"input":4.5,"cache_read":0.15,"output":13.5}},"schedule":"deepseek_cn_through_2027"}'::jsonb),
    ('openai','gpt-6.2-sol',
     '{"standard_short_per_million_tokens":{"input":2,"cache_read":0.10,"output":10,"cache_write_30m":2.5,"cache_write_12h":5},"long_context":{"over_input_tokens":272000,"input_multiplier":2,"output_multiplier":1.5}}'::jsonb),
    ('openai','gpt-6.1-sol',
     '{"standard_short_per_million_tokens":{"input":2,"cache_read":0.10,"output":10,"cache_write_30m":2.5,"cache_write_12h":5},"long_context":{"over_input_tokens":272000,"input_multiplier":2,"output_multiplier":1.5}}'::jsonb),
    ('openai','gpt-6.2-astra',
     '{"standard_short_per_million_tokens":{"input":8,"cache_read":0.40,"output":40,"cache_write_30m":10,"cache_write_12h":20},"long_context":{"over_input_tokens":272000,"input_multiplier":2,"output_multiplier":1.5}}'::jsonb),
    ('openai','gpt-6-astra',
     '{"standard_short_per_million_tokens":{"input":10,"cache_read":1,"output":50,"cache_write_30m":12.5,"cache_write_12h":25},"long_context":{"over_input_tokens":272000,"input_multiplier":2,"output_multiplier":1.5}}'::jsonb),
    ('openai','gpt-6.1-terra',
     '{"standard_short_per_million_tokens":{"input":1,"cache_read":0.05,"output":5,"cache_write_30m":1.25,"cache_write_12h":2.50},"long_context":{"over_input_tokens":272000,"input_multiplier":2,"output_multiplier":1.5}}'::jsonb),
    ('openai','gpt-6-luna',
     '{"standard_short_per_million_tokens":{"input":0.10,"cache_read":0.01,"output":0.50,"cache_write":0.125},"long_context":{"over_input_tokens":272000,"input_multiplier":2,"output_multiplier":1.5}}'::jsonb),
    ('openai','gpt-image-2.6-flare',
     '{"standard_per_million_tokens":{"text_input":5,"text_cache_read":1.25,"image_input":8,"image_cache_read":2,"image_output":30}}'::jsonb),
    ('openai','gpt-image-2.5-flare',
     '{"standard_per_million_tokens":{"text_input":5,"text_cache_read":1.25,"image_input":8,"image_cache_read":2,"image_output":30}}'::jsonb),
    ('openai','gpt-image-2.6-sunburst',
     '{"standard_per_million_tokens":{"text_input":5,"text_cache_read":1.25,"image_input":8,"image_cache_read":2,"image_output":30}}'::jsonb),
    ('openai','gpt-image-2.5-sunburst',
     '{"standard_per_million_tokens":{"text_input":5,"text_cache_read":1.25,"image_input":8,"image_cache_read":2,"image_output":30}}'::jsonb)
) details(adapter_key,model_id,pricing)
WHERE p.adapter_key=details.adapter_key AND p.provider_model_id=details.model_id;

UPDATE catalog.model_price_preset
SET official_price=jsonb_build_object('unit',unit,'rates',rule),
    official_price_observed_on=CASE WHEN adapter_key='volcengine_speech' THEN DATE '2026-11-09' ELSE DATE '2026-11-27' END
WHERE official_price IS NULL AND rule IS NOT NULL
  AND adapter_key IN ('volcengine_ark','volcengine_speech');

-- Official published rates that require a tier or duration meter remain reference data.
WITH nonflat(adapter_key,model_id,source_url,reference,pricing) AS (
  VALUES
    ('volcengine_ark','doubao-seed-2-0-lite-260428','https://docs.volcengine.com/docs/ark/model-pricing',
     '常规推理按输入长度和文本／音频分别计价',
     '{"unit":"per_million_tokens","online_tiers":[{"up_to_k_tokens":32,"input_text":0.6,"input_audio":9,"cache_read_text":0.12,"cache_read_audio":1.8,"output":3.6},{"up_to_k_tokens":128,"input_text":0.9,"input_audio":13.5,"cache_read_text":0.18,"cache_read_audio":2.7,"output":5.4},{"up_to_k_tokens":256,"input_text":1.8,"input_audio":27,"cache_read_text":0.36,"cache_read_audio":5.4,"output":10.8}],"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('volcengine_ark','doubao-seed-2-0-mini-260428','https://docs.volcengine.com/docs/ark/model-pricing',
     '常规推理按输入长度和文本／音频分别计价',
     '{"unit":"per_million_tokens","online_tiers":[{"up_to_k_tokens":32,"input_text":0.2,"input_audio":3,"cache_read_text":0.04,"cache_read_audio":0.6,"output":2},{"up_to_k_tokens":128,"input_text":0.4,"input_audio":6,"cache_read_text":0.08,"cache_read_audio":1.2,"output":4},{"up_to_k_tokens":256,"input_text":0.8,"input_audio":12,"cache_read_text":0.16,"cache_read_audio":2.4,"output":8}],"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('volcengine_ark','doubao-seed-character-260628','https://docs.volcengine.com/docs/ark/model-pricing',
     '常规推理按输入长度档位计价',
     '{"unit":"per_million_tokens","online_tiers":[{"up_to_k_tokens":32,"input":0.80,"cache_read":0.16,"output":2},{"up_to_k_tokens":128,"input":1.2,"cache_read":0.16,"output":6}],"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('volcengine_ark','doubao-seed-character-251128','https://docs.volcengine.com/docs/ark/model-pricing',
     '同系列常规推理按输入长度档位计价',
     '{"unit":"per_million_tokens","online_tiers":[{"up_to_k_tokens":32,"input":0.80,"cache_read":0.16,"output":2},{"up_to_k_tokens":128,"input":1.2,"cache_read":0.16,"output":6}],"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('volcengine_ark','deepseek-v4-1-flash-261017','https://docs.volcengine.com/docs/ark/model-pricing',
     '常规推理按请求完成时刻匹配高峰或空闲费率',
     '{"unit":"per_million_tokens","peak":{"input":2,"cache_read":0.04,"output":8},"off_peak":{"input":1,"cache_read":0.02,"output":4},"timezone":"Asia/Shanghai","peak_weekday_hours":[["09:00","12:00"],["14:00","18:00"]],"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('volcengine_ark','deepseek-v4-1-flash-260910','https://docs.volcengine.com/docs/ark/model-pricing',
     '同系列常规推理按请求完成时刻匹配高峰或空闲费率',
     '{"unit":"per_million_tokens","peak":{"input":2,"cache_read":0.04,"output":8},"off_peak":{"input":1,"cache_read":0.02,"output":4},"timezone":"Asia/Shanghai","peak_weekday_hours":[["09:00","12:00"],["14:00","18:00"]],"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('volcengine_ark','deepseek-v4-1-flash-economy-261017','https://docs.volcengine.com/docs/ark/model-pricing',
     '常规推理按请求完成时刻匹配高峰或空闲费率',
     '{"unit":"per_million_tokens","peak":{"input":1.6,"cache_read":0.032,"output":6.4},"off_peak":{"input":0.8,"cache_read":0.016,"output":3.2},"timezone":"Asia/Shanghai","peak_weekday_hours":[["09:00","12:00"],["14:00","18:00"]],"cache_storage_per_million_tokens_per_hour":0.017}'::jsonb),
    ('volcengine_motion','jimeng_dreamactor_m20_gen_video','https://docs.volcengine.com/docs/jimeng-ai/action-imitation-20-product-introduction',
     '动作模仿 2.0 按生成视频时长 ¥0.40 / 秒',
     '{"unit":"per_second","meter":"output_video_seconds","rate":0.4}'::jsonb),
    ('volcengine_avatar','jimeng_realman_avatar_picture_omni_v15','https://docs.volcengine.com/docs/jimeng-ai/product-introduction',
     'OmniHuman 1.5 按生成视频时长 ¥1 / 秒',
     '{"unit":"per_second","meter":"output_video_seconds","rate":1}'::jsonb)
)
INSERT INTO catalog.model_price_preset
    (adapter_key,provider_model_id,currency,source_url,reference_lines,official_price,official_price_observed_on)
SELECT adapter_key,model_id,'CNY',source_url,jsonb_build_array(reference),pricing,DATE '2026-11-27' FROM nonflat
ON CONFLICT (adapter_key,provider_model_id) DO UPDATE
SET currency=EXCLUDED.currency,source_url=EXCLUDED.source_url,reference_lines=EXCLUDED.reference_lines,
    official_price=EXCLUDED.official_price,official_price_observed_on=EXCLUDED.official_price_observed_on;

-- Executable standard text rates derived from the public snapshots above.
-- Rates are original-currency decimals per million tokens. Thresholds are
-- inclusive total prompt tokens. Ark documents the two older IDs under the
-- same standard pricing families in the model list and the pricing table.
-- https://docs.volcengine.com/docs/ark/model-list?lang=zh
-- https://openrouter.ai/docs/guides/overview/models#pricing-overrides
WITH text_rates(adapter_key, model_id, tariff) AS (
    VALUES
    ('deepseek','deepseek-flash','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.04","cache_write":"2","output":"8"}],"schedule":"deepseek_cn_through_2027","off_peak":{"input":"1","cache_read":"0.02","cache_write":"1","output":"4"}}'::jsonb),
    ('deepseek','deepseek-v4-pro','{"tiers":[{"from_input":0,"input":"9","cache_read":"0.3","cache_write":"9","output":"27"}],"schedule":"deepseek_cn_through_2027","off_peak":{"input":"4.5","cache_read":"0.15","cache_write":"4.5","output":"13.5"}}'::jsonb),
    ('openai','gpt-6.2-astra','{"tiers":[{"from_input":0,"input":"8","cache_read":"0.4","cache_write":"10","output":"40"},{"from_input":272001,"input":"16","cache_read":"0.8","cache_write":"20","output":"60"}]}'::jsonb),
    ('openai','gpt-6-astra','{"tiers":[{"from_input":0,"input":"10","cache_read":"1","cache_write":"12.5","output":"50"},{"from_input":272001,"input":"20","cache_read":"2","cache_write":"25","output":"75"}]}'::jsonb),
    ('openai','gpt-6-luna','{"tiers":[{"from_input":0,"input":"0.1","cache_read":"0.01","cache_write":"0.125","output":"0.5"},{"from_input":272001,"input":"0.2","cache_read":"0.02","cache_write":"0.25","output":"0.75"}]}'::jsonb),
    ('openai','gpt-6.2-sol','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.1","cache_write":"2.5","output":"10"},{"from_input":272001,"input":"4","cache_read":"0.2","cache_write":"5","output":"15"}]}'::jsonb),
    ('openai','gpt-6.1-sol','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.1","cache_write":"2.5","output":"10"},{"from_input":272001,"input":"4","cache_read":"0.2","cache_write":"5","output":"15"}]}'::jsonb),
    ('openai','gpt-6.1-terra','{"tiers":[{"from_input":0,"input":"1","cache_read":"0.05","cache_write":"1.25","output":"5"},{"from_input":272001,"input":"2","cache_read":"0.1","cache_write":"2.5","output":"7.5"}]}'::jsonb),
    ('openrouter','anthropic/claude-haiku-5.5','{"tiers":[{"from_input":0,"input":"0.1","cache_read":"0.01","cache_write":"0.125","output":"0.5"},{"from_input":100001,"input":"0.5","cache_read":"0.05","cache_write":"0.625","output":"2.5"}]}'::jsonb),
    ('openrouter','google/gemini-2.5-flash','{"tiers":[{"from_input":0,"input":"0.3","cache_read":"0.03","cache_write":"0.0833333333333333","output":"2.5"}]}'::jsonb),
    ('openrouter','google/gemini-2.5-pro','{"tiers":[{"from_input":0,"input":"1.25","cache_read":"0.125","cache_write":"0.375","output":"10"},{"from_input":200001,"input":"2.5","cache_read":"0.25","cache_write":"0.375","output":"15","reasoning":"10"}]}'::jsonb),
    ('openrouter','google/gemini-3.7-flash','{"tiers":[{"from_input":0,"input":"0.75","cache_read":"0.075","cache_write":"0.0416666666666667","output":"3.75"}]}'::jsonb),
    ('openrouter','google/gemini-3.8-flash','{"tiers":[{"from_input":0,"input":"0.825","cache_read":"0.0825","cache_write":"0.0416666666666667","output":"4.125"}]}'::jsonb),
    ('openrouter','google/gemini-4-argon','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.1","cache_write":"0.1875","output":"10"}]}'::jsonb),
    ('openrouter','openai/gpt-5.4','{"tiers":[{"from_input":0,"input":"2.5","cache_read":"0.25","cache_write":"2.5","output":"15"},{"from_input":272001,"input":"5","cache_read":"0.5","cache_write":"5","output":"22.5"}]}'::jsonb),
    ('openrouter','openai/gpt-6.1-sol','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.1","cache_write":"2.5","output":"10"},{"from_input":272001,"input":"4","cache_read":"0.2","cache_write":"5","output":"15"}]}'::jsonb),
    ('openrouter','openai/gpt-6.1-terra','{"tiers":[{"from_input":0,"input":"1","cache_read":"0.05","cache_write":"1.25","output":"5"},{"from_input":272001,"input":"2","cache_read":"0.1","cache_write":"2.5","output":"7.5"}]}'::jsonb),
    ('openrouter','x-ai/grok-4.20','{"tiers":[{"from_input":0,"input":"1.25","cache_read":"0.2","cache_write":"1.25","output":"2.5"},{"from_input":200001,"input":"2.5","cache_read":"0.4","cache_write":"2.5","output":"5"}]}'::jsonb),
    ('openrouter','x-ai/grok-4.3','{"tiers":[{"from_input":0,"input":"1.25","cache_read":"0.2","cache_write":"1.25","output":"2.5"},{"from_input":200001,"input":"2.5","cache_read":"0.4","cache_write":"2.5","output":"5"}]}'::jsonb),
    ('openrouter','x-ai/grok-4.5','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.3","cache_write":"2","output":"6"},{"from_input":200001,"input":"4","cache_read":"0.6","cache_write":"4","output":"12"}]}'::jsonb),
    ('openrouter','x-ai/grok-4.6','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.5","cache_write":"2","output":"6"},{"from_input":200001,"input":"4","cache_read":"1","cache_write":"4","output":"12"}]}'::jsonb),
    ('openrouter','x-ai/grok-4.7','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.5","cache_write":"2","output":"6"},{"from_input":200001,"input":"4","cache_read":"1","cache_write":"4","output":"12"}]}'::jsonb),
    ('volcengine_ark','deepseek-v4-1-flash-260910','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.04","cache_write":"2","output":"8"}],"schedule":"ark_weekday_cn","off_peak":{"input":"1","cache_read":"0.02","cache_write":"1","output":"4"}}'::jsonb),
    ('volcengine_ark','deepseek-v4-1-flash-261017','{"tiers":[{"from_input":0,"input":"2","cache_read":"0.04","cache_write":"2","output":"8"}],"schedule":"ark_weekday_cn","off_peak":{"input":"1","cache_read":"0.02","cache_write":"1","output":"4"}}'::jsonb),
    ('volcengine_ark','deepseek-v4-1-flash-economy-261017','{"tiers":[{"from_input":0,"input":"1.6","cache_read":"0.032","cache_write":"1.6","output":"6.4"}],"schedule":"ark_weekday_cn","off_peak":{"input":"0.8","cache_read":"0.016","cache_write":"0.8","output":"3.2"}}'::jsonb),
    ('volcengine_ark','doubao-seed-2-0-lite-260428','{"tiers":[{"from_input":0,"input":"0.6","cache_read":"0.12","cache_write":"0.6","output":"3.6"},{"from_input":32001,"input":"0.9","cache_read":"0.18","cache_write":"0.9","output":"5.4"},{"from_input":128001,"input":"1.8","cache_read":"0.36","cache_write":"1.8","output":"10.8"}],"max_input":224000}'::jsonb),
    ('volcengine_ark','doubao-seed-2-0-mini-260428','{"tiers":[{"from_input":0,"input":"0.2","cache_read":"0.04","cache_write":"0.2","output":"2"},{"from_input":32001,"input":"0.4","cache_read":"0.08","cache_write":"0.4","output":"4"},{"from_input":128001,"input":"0.8","cache_read":"0.16","cache_write":"0.8","output":"8"}],"max_input":224000}'::jsonb),
    ('volcengine_ark','doubao-seed-character-251128','{"tiers":[{"from_input":0,"input":"0.8","cache_read":"0.16","cache_write":"0.8","output":"2"},{"from_input":32001,"input":"1.2","cache_read":"0.16","cache_write":"1.2","output":"6"}],"max_input":96000}'::jsonb),
    ('volcengine_ark','doubao-seed-character-260628','{"tiers":[{"from_input":0,"input":"0.8","cache_read":"0.16","cache_write":"0.8","output":"2"},{"from_input":32001,"input":"1.2","cache_read":"0.16","cache_write":"1.2","output":"6"}],"max_input":128000}'::jsonb)
)
UPDATE catalog.model_price_preset price
SET gateway_text_tariff=text_rates.tariff
FROM text_rates
WHERE price.adapter_key=text_rates.adapter_key AND price.provider_model_id=text_rates.model_id;

-- Speech tariffs are capped by the driver and use official terminal usage.
UPDATE catalog.model_price_preset
SET gateway_media_tariff = CASE provider_model_id
    WHEN 'seed-tts-2.0' THEN '{"meter":"speech_characters_v1","unit_price":"3","unit_size":10000,"max_quantity":16384}'::jsonb
    WHEN 'seed-audio-1.0' THEN '{"meter":"original_audio_seconds_v1","unit_price":"1","unit_size":60,"max_quantity":120}'::jsonb
END
WHERE adapter_key='volcengine_speech' AND provider_model_id IN ('seed-tts-2.0','seed-audio-1.0');

UPDATE catalog.model_price_preset
SET gateway_media_tariff='{"meter":"ark_image_pixels_v1","max_quantity":8,"image":{"tiers":[{"max_pixels":2610000,"unit_price":"0.30"},{"max_pixels":0,"unit_price":"0.60"}],"layer_max":17,"layer_tiers":[{"max_pixels":2610000,"unit_price":"0.15"},{"max_pixels":0,"unit_price":"0.30"}],"free_reference_images":1,"reference_unit_price":"0.02"}}'::jsonb
WHERE adapter_key='volcengine_ark' AND provider_model_id='doubao-seedream-5-0-pro-260628';

UPDATE catalog.model_price_preset
SET gateway_media_tariff='{"meter":"ark_image_pixels_v1","max_quantity":10,"image":{"tiers":[{"max_pixels":2610000,"unit_price":"0.13"},{"max_pixels":4630000,"unit_price":"0.23"},{"max_pixels":8300000,"unit_price":"0.52"}],"layer_max":32,"free_reference_images":0,"reference_unit_price":"0.05"}}'::jsonb,
    official_price='{"output_image":{"tiers":[{"max_pixels":2610000,"price":0.13},{"max_pixels":4630000,"price":0.23},{"max_pixels":8300000,"price":0.52}]},"reference_image":{"first":0.05,"additional":0.05}}'::jsonb,
    official_price_observed_on=DATE '2026-12-09'
WHERE adapter_key='volcengine_ark' AND provider_model_id='doubao-seedream-5-5-261028';

UPDATE catalog.model_price_preset
SET gateway_media_tariff='{"meter":"ark_image_pixels_v1","max_quantity":8,"image":{"tiers":[{"max_pixels":0,"unit_price":"0.12"}],"layer_max":17,"free_reference_images":0,"reference_unit_price":"0"}}'::jsonb,
    official_price='{"output_image":0.12,"reference_image":0}'::jsonb, official_price_observed_on=DATE '2026-12-09'
WHERE adapter_key='volcengine_ark' AND provider_model_id='doubao-seedream-5-0-flash-260915';

UPDATE catalog.model_price_preset
SET gateway_media_tariff='{"meter":"ark_image_pixels_v1","max_quantity":8,"image":{"tiers":[{"max_pixels":0,"unit_price":"0.20"}],"group_max":8,"free_reference_images":0,"reference_unit_price":"0"}}'::jsonb,
    official_price='{"output_image":0.20,"reference_image":0}'::jsonb, official_price_observed_on=DATE '2026-12-09'
WHERE adapter_key='volcengine_ark' AND provider_model_id='doubao-seedream-4-0-250828';


UPDATE catalog.model_price_preset
SET gateway_media_tariff='{"meter":"ark_audio_duration_v1","ark_audio":{"generation":"1","video_dubbing":"6","translation":"4","separation":"0.35"}}'::jsonb,
    official_price='{"output_per_minute":{"generation":1,"video_dubbing":6,"translation":4,"separation_per_track":0.35},"usage_field":"duration_ms"}'::jsonb,
    official_price_observed_on=DATE '2026-12-09'
WHERE adapter_key='volcengine_ark' AND provider_model_id='doubao-seed-audio-1-5-261128';

-- Direct images use classified terminal tokens; aggregators report exact USD.
-- The customer and dispatch limits come from the reviewed CNY model cap.
WITH image_terms(adapter_key, model_id, tariff, reference, pricing_source) AS (
    VALUES
    ('openai','gpt-image-2.6-flare','{"meter":"image_tokens_v1","unit_price":"5","unit_size":1000000,"output_token_price":"30"}'::jsonb,
     'Images API 单图，文本输入 $5 / 百万 Token，图像输出 $30 / 百万 Token','https://developers.openai.com/api/docs/models/gpt-image-2.6-flare'),
    ('openai','gpt-image-2.5-flare','{"meter":"image_tokens_v1","unit_price":"5","unit_size":1000000,"output_token_price":"30"}'::jsonb,
     'Images API 单图，文本输入 $5 / 百万 Token，图像输出 $30 / 百万 Token','https://developers.openai.com/api/docs/models/gpt-image-2.5-flare'),
    ('openai','gpt-image-2.6-sunburst','{"meter":"image_tokens_v1","unit_price":"5","unit_size":1000000,"output_token_price":"30"}'::jsonb,
     'Images API 单图，文本输入 $5 / 百万 Token，图像输出 $30 / 百万 Token','https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst'),
    ('openai','gpt-image-2.5-sunburst','{"meter":"image_tokens_v1","unit_price":"5","unit_size":1000000,"output_token_price":"30"}'::jsonb,
     'Images API 单图，文本输入 $5 / 百万 Token，图像输出 $30 / 百万 Token','https://developers.openai.com/api/docs/models/gpt-image-2.5-sunburst'),
    ('openrouter','openai/gpt-image-2','{"meter":"reported_image_amount_v1","adapter":"openrouter","max_quantity":8}'::jsonb,
     'OpenAI 线路每百万 Token，文本输入 $5、图像输入 $8、图像输出 $30。以 usage.cost 结算。','https://openrouter.ai/api/v1/images/models/openai/gpt-image-2/endpoints'),
    ('openrouter','google/gemini-3.1-flash-image','{"meter":"reported_image_amount_v1","adapter":"openrouter","max_quantity":8}'::jsonb,
     '每百万图像输出 Token，AI Studio / Vertex Global $60、Vertex US $66。以 usage.cost 结算。','https://openrouter.ai/api/v1/images/models/google/gemini-3.1-flash-image/endpoints')
)
UPDATE catalog.model_price_preset AS p
SET gateway_media_tariff=image_terms.tariff, reference_lines=jsonb_build_array(image_terms.reference), source_url=image_terms.pricing_source
FROM image_terms
WHERE p.adapter_key=image_terms.adapter_key AND p.provider_model_id=image_terms.model_id;

-- Keep endpoint billing units in addition to the aggregate model listing.
UPDATE catalog.model_price_preset
SET official_price=official_price || '{"images_endpoint":{"openai":{"input_text":5,"input_image":8,"output_image":30,"unit":"per_million_tokens"}}}'::jsonb
WHERE adapter_key='openrouter' AND provider_model_id='openai/gpt-image-2';
UPDATE catalog.model_price_preset
SET official_price=official_price || '{"images_endpoint":{"google-ai-studio":60,"google-vertex/global":60,"google-vertex/us":66,"unit":"per_million_image_output_tokens"}}'::jsonb
WHERE adapter_key='openrouter' AND provider_model_id='google/gemini-3.1-flash-image';

-- Published single-image output estimates in supplier currency micro-units.
-- OpenAI image-generation guide calculator and Gemini image output pricing.
-- The empty size/quality keys describe a supplier's default when the request
-- has no size/quality field. These baselines never replace terminal usage.
WITH image_estimates(family, amounts) AS (
    VALUES
      ('gpt-image-2.5', '{"1024x1024":{"low":5880,"medium":13170,"high":52680},"1024x1536":{"low":4740,"medium":10290,"high":41160},"1536x1024":{"low":4740,"medium":10290,"high":41160}}'::jsonb),
      ('gpt-image-2.6', '{"1024x1024":{"low":24720,"medium":43470,"high":52680},"1024x1536":{"low":19920,"medium":33960,"high":41160},"1536x1024":{"low":19920,"medium":33960,"high":41160}}'::jsonb),
      ('gpt-image-2', '{"":{"":52680},"1024x1024":{"low":5880,"medium":52680,"high":210720},"1024x1536":{"low":4740,"medium":41160,"high":164640},"1536x1024":{"low":4740,"medium":41160,"high":164640}}'::jsonb),
      ('gemini-3.1-flash-image', '{"":{"":67200},"1024x1024":{"":67200},"1024x1536":{"":67200},"1536x1024":{"":67200}}'::jsonb)
), covered_models(adapter, model_id, family) AS (
    VALUES
      ('openai','gpt-image-2.5-flare','gpt-image-2.5'),
      ('openai','gpt-image-2.5-sunburst','gpt-image-2.5'),
      ('openai','gpt-image-2.6-flare','gpt-image-2.6'),
      ('openai','gpt-image-2.6-sunburst','gpt-image-2.6'),
      ('openrouter','openai/gpt-image-2','gpt-image-2'),
      ('openrouter','google/gemini-3.1-flash-image','gemini-3.1-flash-image')
)
UPDATE catalog.model_price_preset AS p
SET official_price=p.official_price || jsonb_build_object('image_estimate_micros',estimates.amounts)
FROM covered_models AS model JOIN image_estimates AS estimates USING(family)
WHERE p.adapter_key=model.adapter AND p.provider_model_id=model.model_id AND p.currency='USD';

-- Jimeng publishes the rate per second of generated video, without an invoice
-- rounding rule or a billable duration field. Stored nominal amounts use the
-- measured video track. The motion ceiling includes the optional second of intro.
WITH video_terms(adapter_key, model_id, tariff) AS (
    VALUES
    ('volcengine_motion','jimeng_dreamactor_m20_gen_video','{"meter":"output_video_seconds_v1","unit_price":"0.4","unit_size":1,"max_quantity":31,"adapter":"volcengine_motion"}'::jsonb),
    ('volcengine_avatar','jimeng_realman_avatar_picture_omni_v15','{"meter":"output_video_seconds_v1","unit_price":"1","unit_size":1,"max_quantity":60,"adapter":"volcengine_avatar"}'::jsonb)
)
UPDATE catalog.model_price_preset AS p
SET gateway_media_tariff=video_terms.tariff
FROM video_terms
WHERE p.adapter_key=video_terms.adapter_key AND p.provider_model_id=video_terms.model_id;

-- Ark shares the reviewed geometry and supplier rates between estimation and publication.
-- https://docs.volcengine.com/docs/ark/model-pricing?lang=zh
-- https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh
-- Seedance Flash catalogue rates exclude account-specific temporary discounts.
WITH spec AS (
 SELECT preset_version_id, jsonb_set(payload,'{execution,param_schema,1,enum}',
   '["480p","720p","1080p"]'::jsonb) || jsonb_build_object('key','ark-video-26-flash',
   'provider_model_id','doubao-seedance-2-6-flash-261215','display_name','Seedance 2.6 Flash',
   'reviewed_at','2026-12-24') AS body
 FROM catalog.model_preset WHERE preset_version_id='6da07a14-0000-4000-8000-000000000001'
 AND model_key='ark-video-26' AND payload#>>'{execution,param_schema,1,field}'='resolution'
)
INSERT INTO catalog.model_preset(preset_version_id,model_key,ordinal,payload,content_hash)
 SELECT preset_version_id,body->>'key',36,body,encode(sha256(convert_to(body::text,'UTF8')),'hex') FROM spec
ON CONFLICT (preset_version_id,model_key) DO NOTHING;
INSERT INTO catalog.model_price_preset(adapter_key,provider_model_id,currency,source_url,reference_lines)
VALUES ('volcengine_ark','doubao-seedance-2-6-flash-261215','CNY','https://docs.volcengine.com/docs/ark/model-pricing?lang=zh',
 '["刊例原价，每百万视频 Token（无 / 有视频参考）：480p ¥31 / ¥19、720p ¥28 / ¥17、1080p ¥25 / ¥15"]'::jsonb)
ON CONFLICT (adapter_key,provider_model_id) DO NOTHING;

WITH dimensions(resolution, base_width, base_height, four_width, four_height, square, wide_width, wide_height) AS (
    VALUES ('480p', 854, 480, 752, 560, 640, 992, 432),
           ('720p', 1280, 720, 1112, 834, 960, 1470, 630),
           ('1080p', 1920, 1080, 1664, 1248, 1440, 2206, 946),
           ('4k', 3840, 2160, 3326, 2494, 2880, 4398, 1886)
), model_rates(model_id, max_seconds, resolution, without_video, with_video) AS (
    VALUES ('doubao-seedance-2-0-mini-260615', 15, '480p', 23, 14),
           ('doubao-seedance-2-0-mini-260615', 15, '720p', 23, 14),
           ('doubao-seedance-2-0-fast-260128', 15, '480p', 37, 22),
           ('doubao-seedance-2-0-fast-260128', 15, '720p', 37, 22),
           ('doubao-seedance-2-0-260128', 15, '480p', 46, 28),
           ('doubao-seedance-2-0-260128', 15, '720p', 46, 28),
           ('doubao-seedance-2-0-260128', 15, '1080p', 51, 31),
           ('doubao-seedance-2-0-260128', 15, '4k', 26, 16),
           ('doubao-seedance-2-6-flash-261215', 30, '480p', 31, 19),
           ('doubao-seedance-2-6-flash-261215', 30, '720p', 28, 17),
           ('doubao-seedance-2-6-flash-261215', 30, '1080p', 25, 15),
           ('doubao-seedance-2-6-261215', 30, '720p', 70, 42),
           ('doubao-seedance-2-6-261215', 30, '1080p', 77, 46),
           ('doubao-seedance-2-6-261215', 30, '4k', 31, 19),
           ('doubao-seedance-2-5-260628', 30, '480p', 70, 42),
           ('doubao-seedance-2-5-260628', 30, '720p', 70, 42),
           ('doubao-seedance-2-5-260628', 30, '1080p', 77, 46),
           ('doubao-seedance-2-5-260628', 30, '4k', 31, 19),
           ('doubao-seedance-2-5-flash-261115', 30, '480p', 46, 28),
           ('doubao-seedance-2-5-flash-261115', 30, '720p', 46, 28)
), minimums(series, resolution, ratio, tokens) AS (
    -- Public calculator, checked 2026-12-21. Each array starts at four
    -- seconds. Portrait ratios use the transposed landscape geometry.
    -- https://bytedance.larkoffice.com/wiki/FXaYwxzJ5i5Zdik32ipcWzt7nxd?table=tblmNCuMjADrXtDf
    -- https://bytedance.larkoffice.com/wiki/FXaYwxzJ5i5Zdik32ipcWzt7nxd?table=tblheIYDXXwYM43b
    VALUES ('2.0', '480p', '16:9', ARRAY[70308,90396,100440,120528,140616,150660,170748,190836,200880,220968,241056,251100]),
           ('2.0', '480p', '4:3', ARRAY[69090,88830,98700,118440,138180,148050,167790,187530,197400,217140,236880,246750]),
           ('2.0', '480p', '1:1', ARRAY[67200,86400,96000,115200,134400,144000,163200,182400,192000,211200,230400,240000]),
           ('2.0', '480p', '21:9', ARRAY[70308,90396,100440,120528,140616,150660,170748,190836,200880,220968,241056,251100]),
           ('2.0', '720p', '16:9', ARRAY[151200,194400,216000,259200,302400,324000,367200,410400,432000,475200,518400,540000]),
           ('2.0', '720p', '4:3', ARRAY[152153,195625,217361,260834,304306,326042,369514,412986,434723,478195,521667,543403]),
           ('2.0', '720p', '1:1', ARRAY[151200,194400,216000,259200,302400,324000,367200,410400,432000,475200,518400,540000]),
           ('2.0', '720p', '21:9', ARRAY[151938,195349,217055,260466,303877,325582,368993,412404,434109,477520,520931,542637]),
           ('2.0', '1080p', '16:9', ARRAY[340200,437400,486000,583200,680400,729000,826200,923400,972000,1069200,1166400,1215000]),
           ('2.0', '1080p', '4:3', ARRAY[340704,438048,486720,584064,681408,730080,827424,924768,973440,1070784,1168128,1216800]),
           ('2.0', '1080p', '1:1', ARRAY[340200,437400,486000,583200,680400,729000,826200,923400,972000,1069200,1166400,1215000]),
           ('2.0', '1080p', '21:9', ARRAY[342378,440200,489112,586934,684756,733667,831490,929312,978223,1076045,1173868,1222779]),
           ('2.0', '4k', '16:9', ARRAY[1360800,1749600,1944000,2332800,2721600,2916000,3304800,3693600,3888000,4276800,4665600,4860000]),
           ('2.0', '4k', '4:3', ARRAY[1360906,1749736,1944151,2332981,2721811,2916226,3305057,3693887,3888302,4277132,4665962,4860377]),
           ('2.0', '4k', '1:1', ARRAY[1360800,1749600,1944000,2332800,2721600,2916000,3304800,3693600,3888000,4276800,4665600,4860000]),
           ('2.0', '4k', '21:9', ARRAY[1360837,1749648,1944053,2332864,2721675,2916080,3304891,3693702,3888107,4276918,4665728,4860134]),
           ('2.5', '480p', '16:9', ARRAY[67253,86468,96075,115290,134505,144113,163328,182543,192150,211365,230580,240188,259403,278618,288225,307440,326655,336263,355478,374693,384300,403515,422730,432338,451553,470768,480375]),
           ('2.5', '480p', '4:3', ARRAY[69090,88830,98700,118440,138180,148050,167790,187530,197400,217140,236880,246750,266490,286230,296100,315840,335580,345450,365190,384930,394800,414540,434280,444150,463890,483630,493500]),
           ('2.5', '480p', '1:1', ARRAY[67200,86400,96000,115200,134400,144000,163200,182400,192000,211200,230400,240000,259200,278400,288000,307200,326400,336000,355200,374400,384000,403200,422400,432000,451200,470400,480000]),
           ('2.5', '480p', '21:9', ARRAY[70308,90396,100440,120528,140616,150660,170748,190836,200880,220968,241056,251100,271188,291276,301320,321408,341496,351540,371628,391716,401760,421848,441936,451980,472068,492156,502200]),
           ('2.5', '720p', '16:9', ARRAY[151200,194400,216000,259200,302400,324000,367200,410400,432000,475200,518400,540000,583200,626400,648000,691200,734400,756000,799200,842400,864000,907200,950400,972000,1015200,1058400,1080000]),
           ('2.5', '720p', '4:3', ARRAY[152153,195625,217361,260834,304306,326042,369514,412986,434723,478195,521667,543403,586875,630348,652084,695556,739028,760764,804237,847709,869445,912917,956390,978126,1021598,1065070,1086806]),
           ('2.5', '720p', '1:1', ARRAY[151200,194400,216000,259200,302400,324000,367200,410400,432000,475200,518400,540000,583200,626400,648000,691200,734400,756000,799200,842400,864000,907200,950400,972000,1015200,1058400,1080000]),
           ('2.5', '720p', '21:9', ARRAY[151938,195349,217055,260466,303877,325582,368993,412404,434109,477520,520931,542637,586048,629459,651164,694575,737986,759691,803102,846513,868219,911630,955041,976746,1020157,1063568,1085273]),
           ('2.5', '1080p', '16:9', ARRAY[340200,437400,486000,583200,680400,729000,826200,923400,972000,1069200,1166400,1215000,1312200,1409400,1458000,1555200,1652400,1701000,1798200,1895400,1944000,2041200,2138400,2187000,2284200,2381400,2430000]),
           ('2.5', '1080p', '4:3', ARRAY[340704,438048,486720,584064,681408,730080,827424,924768,973440,1070784,1168128,1216800,1314144,1411488,1460160,1557504,1654848,1703520,1800864,1898208,1946880,2044224,2141568,2190240,2287584,2384928,2433600]),
           ('2.5', '1080p', '1:1', ARRAY[340200,437400,486000,583200,680400,729000,826200,923400,972000,1069200,1166400,1215000,1312200,1409400,1458000,1555200,1652400,1701000,1798200,1895400,1944000,2041200,2138400,2187000,2284200,2381400,2430000]),
           ('2.5', '1080p', '21:9', ARRAY[342378,440200,489112,586934,684756,733667,831490,929312,978223,1076045,1173868,1222779,1320601,1418424,1467335,1565157,1662979,1711890,1809713,1907535,1956446,2054269,2152091,2201002,2298824,2396647,2445558]),
           ('2.5', '4k', '16:9', ARRAY[1360800,1749600,1944000,2332800,2721600,2916000,3304800,3693600,3888000,4276800,4665600,4860000,5248800,5637600,5832000,6220800,6609600,6804000,7192800,7581600,7776000,8164800,8553600,8748000,9136800,9525600,9720000]),
           ('2.5', '4k', '4:3', ARRAY[1360906,1749736,1944151,2332981,2721811,2916226,3305057,3693887,3888302,4277132,4665962,4860377,5249208,5638038,5832453,6221283,6610113,6804528,7193358,7582189,7776604,8165434,8554264,8748679,9137509,9526340,9720755]),
           ('2.5', '4k', '1:1', ARRAY[1360800,1749600,1944000,2332800,2721600,2916000,3304800,3693600,3888000,4276800,4665600,4860000,5248800,5637600,5832000,6220800,6609600,6804000,7192800,7581600,7776000,8164800,8553600,8748000,9136800,9525600,9720000]),
           ('2.5', '4k', '21:9', ARRAY[1360837,1749648,1944053,2332864,2721675,2916080,3304891,3693702,3888107,4276918,4665728,4860134,5248944,5637755,5832160,6220971,6609782,6804187,7192998,7581808,7776214,8165024,8553835,8748240,9137051,9525862,9720267])
), floors AS (
    SELECT series,resolution,jsonb_object_agg(ratio,tokens) AS ratios FROM minimums GROUP BY series,resolution
    -- Ark overview calculator v3, 2026-12-23. Freeze the minimum for each
    -- output duration. Actual reference length is applied by VideoTokenTerms.
    UNION ALL
    SELECT '2.6',resolution,jsonb_object_agg(ratio,tokens)
    FROM (
        SELECT resolution,ratio,array_agg(round((sec+ceil(2*sec/3.0))*w*h*24/1024)::bigint ORDER BY sec) tokens
        FROM dimensions CROSS JOIN generate_series(4,30) AS seconds(sec)
        CROSS JOIN LATERAL (VALUES ('16:9',base_width,base_height),('4:3',four_width,four_height),
          ('1:1',square,square),('21:9',wide_width,wide_height)) AS px(ratio,w,h)
        WHERE resolution IN ('480p','720p','1080p','4k')
        GROUP BY resolution,ratio
    ) computed GROUP BY resolution

), profiles AS (
    SELECT model_id, jsonb_build_object(
        'frames_per_second', 24, 'pixels_per_token', 1024,
        'reference_floor_numerator', 2, 'reference_floor_denominator', 3,
        'min_reference_seconds', 2, 'max_reference_seconds', max_seconds,
        'min_output_seconds', 4, 'max_output_seconds', max_seconds,
        'reference_table', jsonb_build_object('version','seedance-' || floors.series || CASE WHEN floors.series='2.6' THEN '-20261223' ELSE '-20261221' END,
            'values',jsonb_object_agg(rate.resolution,floors.ratios)),
        'resolutions', jsonb_object_agg(rate.resolution, jsonb_build_object(
            'cny_per_million_without_video', without_video,
            'cny_per_million_with_video', with_video,
            'geometries', geometry.ratios
        ))
    ) AS estimate
    FROM model_rates rate
    JOIN dimensions size USING (resolution)
    JOIN floors ON floors.resolution=rate.resolution AND floors.series=CASE
        WHEN model_id LIKE 'doubao-seedance-2-0-%' THEN '2.0'
        WHEN model_id LIKE 'doubao-seedance-2-5-%' THEN '2.5'
        WHEN model_id IN ('doubao-seedance-2-6-261215','doubao-seedance-2-6-flash-261215') THEN '2.6' END
    CROSS JOIN LATERAL (
        SELECT CASE WHEN rate.resolution = '480p' AND model_id LIKE 'doubao-seedance-2-0-%'
                    THEN 864 ELSE base_width END AS width,
               CASE WHEN rate.resolution = '480p' AND model_id LIKE 'doubao-seedance-2-0-%'
                    THEN 496 ELSE base_height END AS height
    ) landscape
    CROSS JOIN LATERAL (
        SELECT jsonb_object_agg(ratio, jsonb_build_object('width', w, 'height', h)) AS ratios
        FROM (VALUES ('16:9', landscape.width, landscape.height), ('9:16', landscape.height, landscape.width),
                     ('4:3', four_width, four_height), ('3:4', four_height, four_width),
                     ('1:1', square, square), ('21:9', wide_width, wide_height)) AS pixels(ratio, w, h)
    ) geometry
    GROUP BY model_id, max_seconds,floors.series
)
UPDATE catalog.model_price_preset price
SET video_estimate = profiles.estimate,
    official_price = jsonb_build_object('unit','per_million_video_tokens','resolutions',profiles.estimate->'resolutions'),
    official_price_observed_on = CASE WHEN profiles.model_id='doubao-seedance-2-6-flash-261215' THEN DATE '2026-12-24' WHEN profiles.model_id='doubao-seedance-2-6-261215' THEN DATE '2026-12-22' ELSE DATE '2026-11-27' END
FROM profiles
WHERE price.adapter_key = 'volcengine_ark' AND price.provider_model_id = profiles.model_id;

-- Quick onboarding freezes the official text-to-video rate as both the initial
-- sale price and procurement price for the selected output contract.
UPDATE catalog.model_price_preset p
SET quick_onboarding = jsonb_build_object(
    'resolution','720p','ratio','16:9','test_duration_seconds',5,
    'test_prompt','固定机位，窗边的白色陶瓷杯冒着蒸汽，背景虚化，自然日光。',
    'concurrency',2,'rpm',30
)
WHERE p.adapter_key = 'volcengine_ark'
  AND p.provider_model_id IN (
      'doubao-seedance-2-0-mini-260615',
      'doubao-seedance-2-0-fast-260128',
      'doubao-seedance-2-0-260128',
      'doubao-seedance-2-5-flash-261115',
      'doubao-seedance-2-5-260628',
      'doubao-seedance-2-6-flash-261215',
      'doubao-seedance-2-6-261215'
  );

-- https://www.volcengine.com/docs/82379/1330310 (2026-11-13), images/minute.
INSERT INTO catalog.model_image_limit(adapter_key,provider_model_id,images_per_minute) VALUES
 ('volcengine_ark','doubao-seedream-5-0-flash-260915',500),
 ('volcengine_ark','doubao-seedream-5-0-pro-260628',500),
 ('volcengine_ark','doubao-seedream-5-5-261028',500),
 ('volcengine_ark','doubao-seedream-5-0-260128',500),
 ('volcengine_ark','doubao-seedream-5-0-lite-260128',500),
 ('volcengine_ark','doubao-seedream-4-5-251128',500),
 ('volcengine_ark','doubao-seedream-4-0-250828',500)
ON CONFLICT(adapter_key,provider_model_id) DO UPDATE SET images_per_minute=excluded.images_per_minute;

-- Native text-only retrieval uses the exact Ark model documented at
-- https://docs.volcengine.com/docs/ark/vectorization?lang=zh .
-- The official image-input rate is a reference only for this text contract.
INSERT INTO catalog.model_price_preset
    (adapter_key,provider_model_id,currency,source_url,reference_lines,official_price,official_price_observed_on,unit,rule)
VALUES ('volcengine_ark','doubao-embedding-vision-251215','CNY',
        'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh',
        '["文本输入 ¥0.70 / 百万 Token"]'::jsonb,
        '{"unit":"per_million_tokens","text_input":"0.70","image_input":"1.80","display_name":"豆包文本向量"}'::jsonb,
        DATE '2026-11-30','per_1k_tokens','{"input_micros_per_1k":700}'::jsonb)
ON CONFLICT (adapter_key,provider_model_id) DO UPDATE SET
    currency=EXCLUDED.currency,source_url=EXCLUDED.source_url,reference_lines=EXCLUDED.reference_lines,
    official_price=EXCLUDED.official_price,official_price_observed_on=EXCLUDED.official_price_observed_on,
    unit=EXCLUDED.unit,rule=EXCLUDED.rule;
-- Starter models appear first in the provider picker. No deployment identities or secrets.
INSERT INTO catalog.starter_model(adapter_key,provider_model_id,ordinal) VALUES
    ('deepseek','deepseek-flash',1),
    ('deepseek','deepseek-v4-pro',2),
    ('openai','gpt-6-luna',3),
    ('openai','gpt-image-2.5-flare',4),
    ('openai','gpt-image-2.5-sunburst',5),
    ('volcengine_ark','doubao-seedance-2-0-mini-260615',6)
ON CONFLICT (adapter_key,provider_model_id) DO UPDATE SET ordinal=EXCLUDED.ordinal;

INSERT INTO log_center.cursor_key(singleton) VALUES(true) ON CONFLICT (singleton) DO NOTHING;

-- Default observation policy for the local diagnostic environment.
INSERT INTO log_center.recovery_policy(environment,window_seconds,min_success) VALUES('local',300,5) ON CONFLICT (environment) DO NOTHING;

-- AC-PRICE-01. Direct OpenAI Standard reference only. Prices are USD per 1M
-- tokens. Never derive authorization, an FX rate or a selling price from it.
DO $text_seed$
DECLARE
 profile constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c415401';
 retirement constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c415402';
 tariff constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c415403';
 model constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c415404';
 revision constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c415405';
 reference constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c415406';
 parameters constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c415407';
 model_url constant text := 'https://developers.openai.com/api/docs/models/gpt-4o';
BEGIN
 -- An identical seed is a no-op. A different row for the same identity
 -- hits the immutable trigger rather than silently retaining a stale value.
 INSERT INTO catalog.source_evidence AS current_row(id,kind,url,observed_at,locator) VALUES
  (profile,'model',model_url,'2026-12-21','Context window, features and alias snapshot'),
  (retirement,'retirement','https://developers.openai.com/api/docs/deprecations','2026-12-21','2027-01-14 / gpt-4o'),
  (parameters,'parameters','https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create','2026-12-21','Chat Completions / request parameters and service tier'),
  (tariff,'tariff',model_url,'2026-12-21','Text tokens / Standard')
 ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
 INSERT INTO catalog.upstream_model AS current_row(id,provider,protocol,region,upstream_id,display_name,base_url,is_alias)
 VALUES(model,'openai','openai_chat','global','gpt-4o','GPT-4o','https://api.openai.com/v1',true)
 ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
 INSERT INTO catalog.upstream_revision AS current_row(id,upstream_model_id,snapshot_key,source_id,response_model,retire_at,retirement_source_id)
 VALUES(revision,model,'2026-12-21',profile,'gpt-4o-2024-08-06','2027-01-14 00:00:00+00',retirement)
 ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
 INSERT INTO catalog.text_profile AS current_row(upstream_revision_id,context_tokens,max_output_tokens,supports_stream,supports_tools,supports_images,
  parameter_source_id,temperature_min,temperature_max,top_p_min,top_p_max,max_stop_sequences)
 VALUES(revision,128000,16384,true,true,true,parameters,0,2,0,1,4)
 ON CONFLICT (upstream_revision_id) DO UPDATE SET upstream_revision_id=excluded.upstream_revision_id WHERE current_row.* IS DISTINCT FROM excluded.*;
 INSERT INTO catalog.reference_tariff AS current_row(id,upstream_revision_id,source_id,service_tier,currency,input_rate,cached_rate,output_rate)
 VALUES(reference,revision,tariff,'standard','USD',2.50,1.25,10.00)
 ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
END $text_seed$;

-- Standard synchronous chat, default retention. Freeze the exact reviewed
-- preset tiers; later catalogue edits cannot change a published price.
DO $context_seed$
DECLARE
 item record; doc text; ref uuid; spec uuid; model uuid; revision uuid; price uuid;
BEGIN
 FOR item IN SELECT * FROM catalog.model_price_preset
 WHERE adapter_key='openai' AND provider_model_id IN ('gpt-6-luna','gpt-6.2-sol')
 AND currency='USD' AND gateway_text_tariff#>>'{tiers,1,from_input}'='272001'
 AND jsonb_array_length(gateway_text_tariff->'tiers')=2
 LOOP
  doc:='https://developers.openai.com/api/docs/models/'||item.provider_model_id;
  spec:=md5('spec:'||doc)::uuid; model:=md5('model:'||doc)::uuid;
  revision:=md5('revision:20261223:'||doc)::uuid; price:=md5('price:20261223:'||doc)::uuid;
  ref:=md5('reference:20261223:'||doc)::uuid;
  INSERT INTO catalog.source_evidence AS current_row VALUES
   (spec,'model',doc,'2026-12-23',item.provider_model_id),
   (price,'tariff',item.source_url,'2026-12-23',item.provider_model_id||' Standard / default retention')
  ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
  INSERT INTO catalog.upstream_model AS current_row VALUES
   (model,'openai','openai_chat','global',item.provider_model_id,CASE WHEN item.provider_model_id='gpt-6-luna' THEN 'GPT-6 Luna' ELSE 'GPT-6.2 Sol' END,'https://api.openai.com/v1',false)
  ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
  INSERT INTO catalog.upstream_revision AS current_row(id,upstream_model_id,snapshot_key,source_id,response_model)
  VALUES(revision,model,'2026-12-23',spec,item.provider_model_id)
  ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
  INSERT INTO catalog.text_profile AS current_row(upstream_revision_id,context_tokens,max_output_tokens,supports_stream,supports_tools,supports_images,parameter_source_id,temperature_min,temperature_max,top_p_min,top_p_max,max_stop_sequences)
  VALUES(revision,922000,128000,true,false,false,spec,1,1,1,1,1)
  ON CONFLICT (upstream_revision_id) DO UPDATE SET upstream_revision_id=excluded.upstream_revision_id WHERE current_row.* IS DISTINCT FROM excluded.*;
  INSERT INTO catalog.reference_tariff AS current_row(id,upstream_revision_id,source_id,service_tier,currency,input_rate,cached_rate,output_rate,text_tiers)
  SELECT ref,revision,price,'standard_context','USD',(tier->>'input')::numeric,(tier->>'cache_read')::numeric,(tier->>'output')::numeric,item.gateway_text_tariff->'tiers'
  FROM (SELECT item.gateway_text_tariff#>'{tiers,0}' AS tier) first_rate
  ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
 END LOOP;
END $context_seed$;

-- Exact DeepSeek direct contracts. Price bands come from the same public
-- CNY reference as the supplier catalog. No credential or account approval.
DO $deepseek_seed$
DECLARE
 profile constant uuid := '456b882c-421c-4fdd-b2d7-000000000001';
 parameters constant uuid := '456b882c-421c-4fdd-b2d7-000000000002';
 tariff constant uuid := '456b882c-421c-4fdd-b2d7-000000000003';
 pricing constant text := 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/';
 item record;
 rates jsonb;
BEGIN
 INSERT INTO catalog.source_evidence AS current_row(id,kind,url,observed_at,locator) VALUES
 (profile,'model',pricing,'2026-12-22','DeepSeek-V4.1-Flash-1214 / DeepSeek-V4-Pro-0813'),
 (parameters,'parameters','https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/','2026-12-22','Chat Completions / non-thinking text'),
 (tariff,'tariff',pricing,'2026-12-22','CNY per million tokens / peak and off-peak in Beijing')
 ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
 FOR item IN SELECT * FROM (VALUES
   ('deepseek-flash','DeepSeek-V4.1-Flash','DeepSeek-V4.1-Flash-1214',true,
    '456b882c-421c-4fdd-b2d7-000000000011'::uuid,'456b882c-421c-4fdd-b2d7-000000000012'::uuid,
    '456b882c-421c-4fdd-b2d7-000000000013'::uuid,'456b882c-421c-4fdd-b2d7-000000000014'::uuid),
   ('deepseek-v4-pro','DeepSeek-V4-Pro','DeepSeek-V4-Pro-0813',false,
    '456b882c-421c-4fdd-b2d7-000000000021'::uuid,'456b882c-421c-4fdd-b2d7-000000000022'::uuid,
    '456b882c-421c-4fdd-b2d7-000000000023'::uuid,'456b882c-421c-4fdd-b2d7-000000000024'::uuid))
   AS v(upstream,name,snapshot,images,model,revision,peak,off_peak)
 LOOP
   SELECT gateway_text_tariff INTO STRICT rates FROM catalog.model_price_preset
   WHERE adapter_key='deepseek' AND provider_model_id=item.upstream AND currency='CNY'
     AND source_url=pricing AND gateway_text_tariff->>'schedule'='deepseek_cn_through_2027'
     AND jsonb_array_length(gateway_text_tariff->'tiers')=1;
   INSERT INTO catalog.upstream_model AS current_row(id,provider,protocol,region,upstream_id,display_name,base_url,is_alias)
   VALUES(item.model,'deepseek','openai_chat','cn',item.upstream,item.name,'https://api.deepseek.com/v1',true)
   ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
   INSERT INTO catalog.upstream_revision AS current_row(id,upstream_model_id,snapshot_key,source_id,response_model)
   VALUES(item.revision,item.model,item.snapshot,profile,item.snapshot)
   ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
   INSERT INTO catalog.text_profile AS current_row(upstream_revision_id,context_tokens,max_output_tokens,supports_stream,
    supports_tools,supports_images,parameter_source_id,temperature_min,temperature_max,top_p_min,top_p_max,max_stop_sequences)
   VALUES(item.revision,1048576,393216,true,true,item.images,parameters,0,2,0,1,4)
   ON CONFLICT (upstream_revision_id) DO UPDATE SET upstream_revision_id=excluded.upstream_revision_id WHERE current_row.* IS DISTINCT FROM excluded.*;
   INSERT INTO catalog.reference_tariff AS current_row(id,upstream_revision_id,source_id,service_tier,currency,input_rate,cached_rate,output_rate)
   SELECT band.id,item.revision,tariff,band.tier,'CNY',(band.prices->>'input')::numeric,(band.prices->>'cache_read')::numeric,(band.prices->>'output')::numeric
   FROM (VALUES(item.peak,'deepseek_cn_through_2027',rates#>'{tiers,0}'),(item.off_peak,'off_peak',rates->'off_peak')) band(id,tier,prices)
   ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
 END LOOP;
END $deepseek_seed$;

-- Immutable references copied from the same reviewed presets as the picker.
-- No channel, commercial approval, credential or route is created here.
-- GPT Image 2 uses the Images API text-to-image contract and the existing
-- size/quality estimates. Only terminal token usage is settled.
WITH spec AS (
 SELECT preset_version_id, payload || jsonb_build_object('key','openai-image-2',
  'provider_model_id','gpt-image-2','display_name','GPT Image 2','reviewed_at','2026-12-24') AS body
 FROM catalog.model_preset WHERE preset_version_id='6da07a11-0000-4000-8000-000000000009'
 AND model_key='openai-image-flare'
)
INSERT INTO catalog.model_preset(preset_version_id,model_key,ordinal,payload,content_hash)
 SELECT preset_version_id,body->>'key',10,body,encode(sha256(convert_to(body::text,'UTF8')),'hex') FROM spec
ON CONFLICT (preset_version_id,model_key) DO NOTHING;

INSERT INTO catalog.model_price_preset(adapter_key,provider_model_id,currency,source_url,reference_lines,
 official_price,official_price_observed_on,gateway_media_tariff)
SELECT 'openai','gpt-image-2','USD','https://developers.openai.com/api/docs/pricing/',
 '["Images API 单图，文本输入 $5 / 百万 Token，图像输出 $30 / 百万 Token"]'::jsonb,
 jsonb_build_object('standard_per_million_tokens','{"text_input":5,"image_input":8,"image_output":30,"text_cache_read":1.25,"image_cache_read":2}'::jsonb,
 'image_estimate_micros',(official_price->'image_estimate_micros')-''),
 DATE '2026-12-24','{"meter":"image_tokens_v1","unit_price":"5","unit_size":1000000,"output_token_price":"30"}'::jsonb
FROM catalog.model_price_preset WHERE adapter_key='openrouter' AND provider_model_id='openai/gpt-image-2'
ON CONFLICT (adapter_key,provider_model_id) DO NOTHING;

DO $media_seed$
DECLARE
 v constant uuid := '6da07a14-0000-4000-8000-000000000001';
 media record;
 spec_id uuid; parameter_id uuid; price_id uuid;
 model_id uuid; revision_id uuid; tariff_id uuid;
 protocol_name text; doc text;
BEGIN
 FOR media IN SELECT m.preset_version_id,m.model_key, m.ordinal+CASE WHEN p.adapter_key='openai' THEN 100 ELSE 0 END AS ordinal, m.payload, p.*
 FROM catalog.model_preset m JOIN catalog.model_price_preset p
 ON p.adapter_key=m.payload->>'adapter_key' AND p.provider_model_id=m.payload->>'provider_model_id'
 WHERE m.payload->>'lifecycle'='active' AND p.official_price_observed_on IS NOT NULL AND ((m.preset_version_id=v
 AND p.adapter_key='volcengine_ark' AND p.currency='CNY' AND p.official_price_observed_on IS NOT NULL
 AND ((m.payload->>'capability'='audio.generate' AND p.gateway_media_tariff->>'meter'='ark_audio_duration_v1')
   OR (m.payload->>'capability'='image.generate' AND p.gateway_media_tariff->>'meter'='ark_image_pixels_v1')
   OR (m.payload->>'capability'='video.generate' AND (p.video_estimate ? 'reference_table' OR p.video_estimate->>'max_reference_seconds'='0') AND p.quick_onboarding IS NOT NULL)))
 OR (m.preset_version_id='6da07a11-0000-4000-8000-000000000009' AND p.adapter_key='openai' AND p.currency='USD'
 AND m.payload->'modes'='["text2image"]' AND p.gateway_media_tariff->>'meter'='image_tokens_v1' AND p.official_price ? 'image_estimate_micros'))
 LOOP
  spec_id := ('c7448f85-7e52-4673-a2e2-cf832c416' || lpad(media.ordinal::text,3,'0'))::uuid;
  parameter_id := ('c7448f85-7e52-4673-a2e2-cf832c417' || lpad(media.ordinal::text,3,'0'))::uuid;
  price_id := ('c7448f85-7e52-4673-a2e2-cf832c418' || lpad(media.ordinal::text,3,'0'))::uuid;
  model_id := ('c7448f85-7e52-4673-a2e2-cf832c419' || lpad(media.ordinal::text,3,'0'))::uuid;
  revision_id := ('c7448f85-7e52-4673-a2e2-cf832c420' || lpad(media.ordinal::text,3,'0'))::uuid;
  tariff_id := ('c7448f85-7e52-4673-a2e2-cf832c421' || lpad(media.ordinal::text,3,'0'))::uuid;
  protocol_name := CASE WHEN media.video_estimate IS NULL THEN 'ark_image' ELSE 'ark_video' END;
  doc := 'https://docs.volcengine.com/docs/ark/' || CASE WHEN protocol_name='ark_image'
    THEN 'image-generation-api' ELSE 'create-video-generation-task-api' END;
  IF media.gateway_media_tariff->>'meter'='ark_audio_duration_v1' THEN
   protocol_name:='ark_audio'; doc:='https://docs.volcengine.com/docs/ark/seed-audio-1-5';
  END IF;
  IF media.adapter_key='openai' THEN protocol_name:='openai_image'; doc:=media.source_url; END IF;
  IF media.provider_model_id='gpt-image-2' THEN doc:=media.payload->>'source_url'; END IF;
  INSERT INTO catalog.source_evidence AS current_row(id,kind,url,observed_at,locator) VALUES
   (spec_id,'model',doc,CASE WHEN media.provider_model_id IN ('gpt-image-2','doubao-seedance-2-6-flash-261215') THEN DATE '2026-12-24' ELSE DATE '2026-12-21' END,media.provider_model_id),
   (parameter_id,'parameters',doc,CASE WHEN media.provider_model_id IN ('gpt-image-2','doubao-seedance-2-6-flash-261215') THEN DATE '2026-12-24' ELSE DATE '2026-12-21' END,media.provider_model_id),
   (price_id,'tariff',media.source_url,media.official_price_observed_on,media.provider_model_id)
  ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
  INSERT INTO catalog.upstream_model AS current_row(id,provider,protocol,region,upstream_id,display_name,base_url,is_alias)
  VALUES (model_id,media.adapter_key,protocol_name,CASE WHEN media.adapter_key='openai' THEN 'global' ELSE 'cn-beijing' END,media.provider_model_id,
    media.payload->>'display_name',CASE WHEN media.adapter_key='openai' THEN 'https://api.openai.com/v1' ELSE 'https://ark.cn-beijing.volces.com/api/v3' END,false)
  ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
  INSERT INTO catalog.upstream_revision AS current_row(id,upstream_model_id,snapshot_key,source_id,response_model)
  VALUES (revision_id,model_id,'2026-12-21',spec_id,media.provider_model_id)
  ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
  INSERT INTO catalog.reference_tariff AS current_row(id,upstream_revision_id,source_id,service_tier,currency)
  VALUES(tariff_id,revision_id,price_id,'media',media.currency)
  ON CONFLICT (id) DO UPDATE SET id=excluded.id WHERE current_row.* IS DISTINCT FROM excluded.*;
  INSERT INTO catalog.media_profile AS current_row(upstream_revision_id,preset_version_id,model_key,parameter_source_id,
   reference_id,image_tariff,video_estimate,video_defaults)
  VALUES(revision_id,media.preset_version_id,media.model_key,parameter_id,tariff_id,media.gateway_media_tariff,media.video_estimate,media.quick_onboarding)
  ON CONFLICT (upstream_revision_id) DO UPDATE SET upstream_revision_id=excluded.upstream_revision_id WHERE current_row.* IS DISTINCT FROM excluded.*;
 END LOOP;
END $media_seed$;

-- Ark online standard, implicit caching, text only. The CN peak calendar is
-- shared with DeepSeek. No explicit cache storage or economy tier.
DO $ark_flash$
DECLARE
 sku constant text := 'deepseek-v4-1-flash-261214';
 doc constant text := 'https://docs.volcengine.com/docs/ark/deepseek-v4-1-flash?lang=zh';
 price constant text := 'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh';
 spec constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c422001';
 params constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c422002';
 tariff constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c422003';
 model constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c422004';
 rev constant uuid := 'c7448f85-7e52-4673-a2e2-cf832c422005';
BEGIN
 INSERT INTO catalog.source_evidence(id,kind,url,observed_at,locator) VALUES
 (spec,'model',doc,'2026-12-24',sku),(params,'parameters',doc,'2026-12-24',sku),
 (tariff,'tariff',price,'2026-12-24',sku) ON CONFLICT(id) DO NOTHING;
 INSERT INTO catalog.upstream_model(id,provider,protocol,region,upstream_id,display_name,base_url,is_alias)
 VALUES(model,'volcengine_ark','openai_chat','cn-beijing',sku,'DeepSeek V4.1 Flash',
 'https://ark.cn-beijing.volces.com/api/v3',false) ON CONFLICT(id) DO NOTHING;
 INSERT INTO catalog.upstream_revision(id,upstream_model_id,snapshot_key,source_id,response_model)
 VALUES(rev,model,sku,spec,sku) ON CONFLICT(id) DO NOTHING;
 -- Limit this release to the reviewed non-thinking text subset.
 INSERT INTO catalog.text_profile(upstream_revision_id,context_tokens,max_output_tokens,supports_stream,
 supports_tools,supports_images,parameter_source_id,temperature_min,temperature_max,top_p_min,top_p_max,max_stop_sequences)
 VALUES(rev,1048576,131072,true,false,false,params,0,2,0,1,16) ON CONFLICT(upstream_revision_id) DO NOTHING;
 INSERT INTO catalog.reference_tariff(id,upstream_revision_id,source_id,service_tier,currency,input_rate,cached_rate,output_rate)
 VALUES ('c7448f85-7e52-4673-a2e2-cf832c422006',rev,tariff,'deepseek_cn_through_2027','CNY',2,0.04,8),
 ('c7448f85-7e52-4673-a2e2-cf832c422007',rev,tariff,'off_peak','CNY',1,0.02,4)
 ON CONFLICT(id) DO NOTHING;
END $ark_flash$;
