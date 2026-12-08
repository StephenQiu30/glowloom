ALTER TABLE ONLY audit.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (service_owner, id, create_time);

ALTER TABLE ONLY bible.character_confirmation
    ADD CONSTRAINT character_confirmation_entry_id_revision_key UNIQUE (entry_id, revision);

ALTER TABLE ONLY bible.character_confirmation
    ADD CONSTRAINT character_confirmation_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.character_confirmation
    ADD CONSTRAINT character_confirmation_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible."character"
    ADD CONSTRAINT character_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible."character"
    ADD CONSTRAINT character_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.character_redirect
    ADD CONSTRAINT character_redirect_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.character_redirect
    ADD CONSTRAINT character_redirect_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.character_split
    ADD CONSTRAINT character_split_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.character_split
    ADD CONSTRAINT character_split_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.character_version
    ADD CONSTRAINT character_version_entry_id_version_no_key UNIQUE (entry_id, version_no);

ALTER TABLE ONLY bible.character_version
    ADD CONSTRAINT character_version_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.character_version
    ADD CONSTRAINT character_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.command
    ADD CONSTRAINT command_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY bible.copy_cleanup_receipt
    ADD CONSTRAINT copy_cleanup_receipt_pkey PRIMARY KEY (snapshot_id);

ALTER TABLE ONLY bible.copy_receipt
    ADD CONSTRAINT copy_receipt_pkey PRIMARY KEY (snapshot_id);

ALTER TABLE ONLY bible.copy_snapshot
    ADD CONSTRAINT copy_snapshot_job_id_key UNIQUE (job_id);

ALTER TABLE ONLY bible.copy_snapshot
    ADD CONSTRAINT copy_snapshot_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.copy_snapshot
    ADD CONSTRAINT copy_snapshot_target_project_id_key UNIQUE (target_project_id);

ALTER TABLE ONLY bible.copy_transfer_receipt
    ADD CONSTRAINT copy_transfer_receipt_pkey PRIMARY KEY (snapshot_id);

ALTER TABLE ONLY bible.location_confirmation
    ADD CONSTRAINT location_confirmation_entry_id_revision_key UNIQUE (entry_id, revision);

ALTER TABLE ONLY bible.location_confirmation
    ADD CONSTRAINT location_confirmation_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.location_confirmation
    ADD CONSTRAINT location_confirmation_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.location
    ADD CONSTRAINT location_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.location
    ADD CONSTRAINT location_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.location_version
    ADD CONSTRAINT location_version_entry_id_version_no_key UNIQUE (entry_id, version_no);

ALTER TABLE ONLY bible.location_version
    ADD CONSTRAINT location_version_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.location_version
    ADD CONSTRAINT location_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.look
    ADD CONSTRAINT look_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.look
    ADD CONSTRAINT look_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.look_version
    ADD CONSTRAINT look_version_character_version_id_look_id_key UNIQUE (character_version_id, look_id);

ALTER TABLE ONLY bible.look_version
    ADD CONSTRAINT look_version_character_version_id_position_key UNIQUE (character_version_id, "position");

ALTER TABLE ONLY bible.look_version
    ADD CONSTRAINT look_version_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.look_version
    ADD CONSTRAINT look_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.prop_confirmation
    ADD CONSTRAINT prop_confirmation_entry_id_revision_key UNIQUE (entry_id, revision);

ALTER TABLE ONLY bible.prop_confirmation
    ADD CONSTRAINT prop_confirmation_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.prop_confirmation
    ADD CONSTRAINT prop_confirmation_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.prop
    ADD CONSTRAINT prop_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.prop
    ADD CONSTRAINT prop_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.prop_version
    ADD CONSTRAINT prop_version_entry_id_version_no_key UNIQUE (entry_id, version_no);

ALTER TABLE ONLY bible.prop_version
    ADD CONSTRAINT prop_version_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.prop_version
    ADD CONSTRAINT prop_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.reference_version
    ADD CONSTRAINT reference_version_look_version_id_position_key UNIQUE (look_version_id, "position");

ALTER TABLE ONLY bible.reference_version
    ADD CONSTRAINT reference_version_look_version_id_role_key UNIQUE (look_version_id, role);

ALTER TABLE ONLY bible.reference_version
    ADD CONSTRAINT reference_version_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.reference_version
    ADD CONSTRAINT reference_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bible.voice_version
    ADD CONSTRAINT voice_version_character_version_id_key UNIQUE (character_version_id);

ALTER TABLE ONLY bible.voice_version
    ADD CONSTRAINT voice_version_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY bible.voice_version
    ADD CONSTRAINT voice_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY billing.budget
    ADD CONSTRAINT budget_pkey PRIMARY KEY (id);

ALTER TABLE ONLY billing.ledger_entry
    ADD CONSTRAINT ledger_entry_pkey PRIMARY KEY (id);

ALTER TABLE ONLY billing.reservation
    ADD CONSTRAINT reservation_operation_id_key UNIQUE (operation_id);

ALTER TABLE ONLY billing.reservation
    ADD CONSTRAINT reservation_pkey PRIMARY KEY (id);

ALTER TABLE ONLY billing.budget
    ADD CONSTRAINT uq_budget_project UNIQUE (project_id);

ALTER TABLE ONLY billing.reservation
    ADD CONSTRAINT uq_reservation_project_operation_id UNIQUE (project_id, operation_id, id);

ALTER TABLE canvas.node
    ADD CONSTRAINT ck_canvas_node_parent_self CHECK (((parent_id IS NULL) OR (parent_id <> id))) NOT VALID;

ALTER TABLE ONLY canvas.command_log
    ADD CONSTRAINT command_log_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.document
    ADD CONSTRAINT document_id_project_unique UNIQUE (id, project_id);

ALTER TABLE ONLY canvas.document
    ADD CONSTRAINT document_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.edge
    ADD CONSTRAINT edge_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT node_document_id_id_key UNIQUE (document_id, id);

ALTER TABLE ONLY canvas.node_input
    ADD CONSTRAINT node_input_pkey PRIMARY KEY (node_id, input_revision);

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT node_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.project_copy_receipt
    ADD CONSTRAINT project_copy_receipt_pkey PRIMARY KEY (snapshot_id);

ALTER TABLE ONLY canvas.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_job_id_key UNIQUE (job_id);

ALTER TABLE ONLY canvas.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.save_receipt
    ADD CONSTRAINT save_receipt_pkey PRIMARY KEY (actor_id, idem_key);

ALTER TABLE ONLY canvas.command_log
    ADD CONSTRAINT uq_canvas_command_rev UNIQUE (document_id, revision);

ALTER TABLE ONLY catalog.capability_default
    ADD CONSTRAINT capability_default_pkey PRIMARY KEY (capability);

ALTER TABLE ONLY catalog.capability
    ADD CONSTRAINT capability_key_key UNIQUE (key);

ALTER TABLE ONLY catalog.capability
    ADD CONSTRAINT capability_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.config_request
    ADD CONSTRAINT config_request_pkey PRIMARY KEY (actor_id, action, target_id, request_id);

ALTER TABLE ONLY catalog.model_candidate
    ADD CONSTRAINT model_candidate_check_id_provider_model_id_capability_key UNIQUE (check_id, provider_model_id, capability);

ALTER TABLE ONLY catalog.model_candidate
    ADD CONSTRAINT model_candidate_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.model_profile
    ADD CONSTRAINT model_profile_model_key_key UNIQUE (model_key);

ALTER TABLE ONLY catalog.model_profile
    ADD CONSTRAINT model_profile_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.model_profile_version
    ADD CONSTRAINT model_profile_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.model_release
    ADD CONSTRAINT model_release_model_id_id_key UNIQUE (model_id, id);

ALTER TABLE ONLY catalog.model_release
    ADD CONSTRAINT model_release_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.model_validation
    ADD CONSTRAINT model_validation_operation_id_key UNIQUE (operation_id);

ALTER TABLE ONLY catalog.model_validation
    ADD CONSTRAINT model_validation_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.price_rule_version
    ADD CONSTRAINT price_rule_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.provider_check
    ADD CONSTRAINT provider_check_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.provider_config_version
    ADD CONSTRAINT provider_config_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.provider_config_version
    ADD CONSTRAINT provider_config_version_provider_id_id_key UNIQUE (provider_id, id);

ALTER TABLE ONLY catalog.provider_config_version
    ADD CONSTRAINT provider_config_version_provider_id_version_no_key UNIQUE (provider_id, version_no);

ALTER TABLE ONLY catalog.provider_credential
    ADD CONSTRAINT provider_credential_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.provider
    ADD CONSTRAINT provider_key_key UNIQUE (key);

ALTER TABLE ONLY catalog.provider
    ADD CONSTRAINT provider_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.provider_preset
    ADD CONSTRAINT provider_preset_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.provider_preset
    ADD CONSTRAINT provider_preset_slug_key UNIQUE (slug);

ALTER TABLE ONLY catalog.provider_preset_version
    ADD CONSTRAINT provider_preset_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalog.provider_preset_version
    ADD CONSTRAINT provider_preset_version_preset_id_version_no_key UNIQUE (preset_id, version_no);

ALTER TABLE ONLY catalog.model_profile_version
    ADD CONSTRAINT uq_model_profile_version UNIQUE (model_profile_id, version_no);

ALTER TABLE ONLY catalog.model_profile_version
    ADD CONSTRAINT uq_model_profile_version_owner UNIQUE (model_profile_id, id);

ALTER TABLE ONLY catalog.price_rule_version
    ADD CONSTRAINT uq_price_rule_version UNIQUE (model_profile_id, version_no);

ALTER TABLE ONLY identity.auth_challenge
    ADD CONSTRAINT auth_challenge_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.auth_event
    ADD CONSTRAINT auth_event_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.authority_proposal
    ADD CONSTRAINT authority_proposal_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.directory_export
    ADD CONSTRAINT directory_export_actor_id_scope_id_request_key_key UNIQUE (actor_id, scope_id, request_key);

ALTER TABLE ONLY identity.directory_export
    ADD CONSTRAINT directory_export_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.email_budget
    ADD CONSTRAINT email_budget_pkey PRIMARY KEY (bucket_key);

ALTER TABLE ONLY identity.invitation
    ADD CONSTRAINT invitation_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.invitation
    ADD CONSTRAINT invitation_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY identity.login_guard
    ADD CONSTRAINT login_guard_pkey PRIMARY KEY (login_key);

ALTER TABLE ONLY identity.mail_delivery
    ADD CONSTRAINT mail_delivery_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY identity.platform_settings
    ADD CONSTRAINT platform_settings_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY identity.security_event
    ADD CONSTRAINT security_event_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.session_refresh_token
    ADD CONSTRAINT session_refresh_token_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.session_refresh_token
    ADD CONSTRAINT session_refresh_token_session_id_generation_key UNIQUE (session_id, generation);

ALTER TABLE ONLY identity.session_refresh_token
    ADD CONSTRAINT session_refresh_token_token_digest_key UNIQUE (token_digest);

ALTER TABLE ONLY identity."user"
    ADD CONSTRAINT user_org_id_id_unique UNIQUE (org_id, id);

ALTER TABLE ONLY identity."user"
    ADD CONSTRAINT user_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.user_session
    ADD CONSTRAINT user_session_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity.user_session
    ADD CONSTRAINT user_session_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY infra.idempotency_record
    ADD CONSTRAINT idempotency_record_pkey PRIMARY KEY (service_owner, id);

ALTER TABLE ONLY infra.outbox
    ADD CONSTRAINT outbox_pkey PRIMARY KEY (service_owner, id, create_time);

ALTER TABLE ONLY infra.processed_event
    ADD CONSTRAINT processed_event_pkey PRIMARY KEY (service_owner, id);

ALTER TABLE ONLY infra.idempotency_record
    ADD CONSTRAINT uq_idempotency_record_natural UNIQUE (service_owner, actor_id, idem_key);

ALTER TABLE ONLY infra.processed_event
    ADD CONSTRAINT uq_processed_event_natural UNIQUE (service_owner, consumer, event_id);

ALTER TABLE ONLY media.library_command
    ADD CONSTRAINT library_command_actor_id_idem_key_key UNIQUE (actor_id, idem_key);

ALTER TABLE ONLY media.library_command
    ADD CONSTRAINT library_command_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.library_folder
    ADD CONSTRAINT library_folder_library_id_id_key UNIQUE (library_id, id);

ALTER TABLE ONLY media.library_folder
    ADD CONSTRAINT library_folder_library_id_parent_id_name_key_key UNIQUE NULLS NOT DISTINCT (library_id, parent_id, name_key);

ALTER TABLE ONLY media.library_folder
    ADD CONSTRAINT library_folder_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.library
    ADD CONSTRAINT library_id_kind_key UNIQUE (id, kind);

ALTER TABLE ONLY media.library_item
    ADD CONSTRAINT library_item_library_id_asset_id_key UNIQUE (library_id, asset_id);

ALTER TABLE ONLY media.library_item
    ADD CONSTRAINT library_item_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.library
    ADD CONSTRAINT library_pkey PRIMARY KEY (id);

ALTER TABLE media.media_asset
    ADD CONSTRAINT media_asset_document_facts_check CHECK (((kind <> 'document'::text) OR ((origin = ANY (ARRAY['upload'::text, 'system'::text])) AND ((byte_size >= 1) AND (byte_size <= 20971520)) AND (sha256 IS NOT NULL) AND (sha256 ~ '^[0-9a-f]{64}$'::text) AND (codec IS NOT NULL) AND (width IS NULL) AND (height IS NULL) AND (duration_ms IS NULL) AND (fps IS NULL) AND (audio_channels IS NULL) AND (file_name IS NOT NULL) AND ((octet_length(file_name) >= 1) AND (octet_length(file_name) <= 255)) AND (file_name = btrim(file_name)) AND (file_name !~ '[[:cntrl:]/\\]'::text) AND (((mime_type = 'text/plain'::text) AND (codec = 'txt'::text) AND (lower(file_name) ~~ '%.txt'::text) AND (object_key ~~ '%.txt'::text)) OR ((mime_type = 'text/markdown'::text) AND (codec = 'md'::text) AND (lower(file_name) ~~ '%.md'::text) AND (object_key ~~ '%.md'::text)) OR ((mime_type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'::text) AND (codec = 'docx'::text) AND (lower(file_name) ~~ '%.docx'::text) AND (object_key ~~ '%.docx'::text)))))) NOT VALID;

ALTER TABLE ONLY media.media_asset
    ADD CONSTRAINT media_asset_object_key_key UNIQUE (object_key);

ALTER TABLE ONLY media.media_asset
    ADD CONSTRAINT media_asset_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.object_location
    ADD CONSTRAINT object_location_id_object_key_key UNIQUE (id, object_key);

ALTER TABLE ONLY media.object_location
    ADD CONSTRAINT object_location_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.object_location
    ADD CONSTRAINT object_location_profile_id_bucket_object_key_key UNIQUE (profile_id, bucket, object_key);

ALTER TABLE ONLY media.package_command
    ADD CONSTRAINT package_command_pkey PRIMARY KEY (actor_id, idem_key);

ALTER TABLE ONLY media.package_job
    ADD CONSTRAINT package_job_actor_id_idem_key_key UNIQUE (actor_id, idem_key);

ALTER TABLE ONLY media.package_job
    ADD CONSTRAINT package_job_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.package_object
    ADD CONSTRAINT package_object_object_key_key UNIQUE (object_key);

ALTER TABLE ONLY media.package_object
    ADD CONSTRAINT package_object_pkey PRIMARY KEY (job_id, object_index);

ALTER TABLE ONLY media.project_copy_object
    ADD CONSTRAINT project_copy_object_pkey PRIMARY KEY (snapshot_id, target_asset_id, rendition_kind);

ALTER TABLE ONLY media.project_copy_object
    ADD CONSTRAINT project_copy_object_target_object_key_key UNIQUE (target_object_key);

ALTER TABLE ONLY media.project_copy_receipt
    ADD CONSTRAINT project_copy_receipt_pkey PRIMARY KEY (snapshot_id);

ALTER TABLE ONLY media.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_job_id_key UNIQUE (job_id);

ALTER TABLE ONLY media.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.purge_command
    ADD CONSTRAINT purge_command_pkey PRIMARY KEY (actor_id, idem_key);

ALTER TABLE ONLY media.purge_item
    ADD CONSTRAINT purge_item_job_id_item_id_key UNIQUE (job_id, item_id);

ALTER TABLE ONLY media.purge_item
    ADD CONSTRAINT purge_item_pkey PRIMARY KEY (job_id, item_index);

ALTER TABLE ONLY media.purge_job
    ADD CONSTRAINT purge_job_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.purge_object
    ADD CONSTRAINT purge_object_pkey PRIMARY KEY (job_id, item_index, rendition_kind);

ALTER TABLE ONLY media.rendition
    ADD CONSTRAINT rendition_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.storage_bucket_evidence
    ADD CONSTRAINT storage_bucket_evidence_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.storage_config_revision
    ADD CONSTRAINT storage_config_revision_config_sha256_key UNIQUE (config_sha256);

ALTER TABLE ONLY media.storage_config_revision
    ADD CONSTRAINT storage_config_revision_pkey PRIMARY KEY (revision);

ALTER TABLE ONLY media.storage_probe_evidence
    ADD CONSTRAINT storage_probe_evidence_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.storage_probe_intent
    ADD CONSTRAINT storage_probe_intent_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.storage_profile
    ADD CONSTRAINT storage_profile_id_bucket_key UNIQUE (id, bucket);

ALTER TABLE ONLY media.storage_profile
    ADD CONSTRAINT storage_profile_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.storage_profile
    ADD CONSTRAINT storage_profile_resource_identity_key UNIQUE (resource_identity);

ALTER TABLE ONLY media.storage_profile
    ADD CONSTRAINT storage_profile_resource_pair_key UNIQUE (id, resource_identity);

ALTER TABLE ONLY media.storage_route
    ADD CONSTRAINT storage_route_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY media.storage_route_lock
    ADD CONSTRAINT storage_route_lock_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY media.storage_work_intent
    ADD CONSTRAINT storage_work_intent_id_profile_id_bucket_key UNIQUE (id, profile_id, bucket);

ALTER TABLE ONLY media.storage_work_intent
    ADD CONSTRAINT storage_work_intent_kind_owner_id_work_id_key UNIQUE (kind, owner_id, work_id);

ALTER TABLE ONLY media.storage_work_intent
    ADD CONSTRAINT storage_work_intent_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.transfer_command
    ADD CONSTRAINT transfer_command_pkey PRIMARY KEY (actor_id, idem_key);

ALTER TABLE ONLY media.transfer_item
    ADD CONSTRAINT transfer_item_job_id_source_item_id_key UNIQUE (job_id, source_item_id);

ALTER TABLE ONLY media.transfer_item
    ADD CONSTRAINT transfer_item_pkey PRIMARY KEY (job_id, item_index);

ALTER TABLE ONLY media.transfer_item
    ADD CONSTRAINT transfer_item_target_item_id_key UNIQUE (target_item_id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_job_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.transfer_object
    ADD CONSTRAINT transfer_object_pkey PRIMARY KEY (job_id, item_index, output_attempt, rendition_kind);

ALTER TABLE ONLY media.transfer_object
    ADD CONSTRAINT transfer_object_target_object_key_key UNIQUE (target_object_key);

ALTER TABLE ONLY media.upload_admission
    ADD CONSTRAINT upload_admission_id_profile_id_bucket_key UNIQUE (id, profile_id, bucket);

ALTER TABLE ONLY media.upload_admission
    ADD CONSTRAINT upload_admission_org_id_actor_id_scope_id_request_key_key UNIQUE (org_id, actor_id, scope_id, request_key);

ALTER TABLE ONLY media.upload_admission
    ADD CONSTRAINT upload_admission_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media.upload_request
    ADD CONSTRAINT upload_request_personal_unique UNIQUE (personal_org_id, principal_id, request_key);

ALTER TABLE ONLY media.upload_request
    ADD CONSTRAINT upload_request_project_unique UNIQUE (project_id, principal_id, request_key);

ALTER TABLE ONLY media.media_asset
    ADD CONSTRAINT uq_media_asset_project_id UNIQUE (project_id, id);

ALTER TABLE ONLY media.rendition
    ADD CONSTRAINT uq_rendition_natural UNIQUE (media_asset_id, kind);

ALTER TABLE ONLY mediatool.depth_command
    ADD CONSTRAINT depth_command_event_id_key UNIQUE (event_id);

ALTER TABLE ONLY mediatool.depth_command
    ADD CONSTRAINT depth_command_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY mediatool.depth_job
    ADD CONSTRAINT depth_job_pkey PRIMARY KEY (id);

ALTER TABLE ONLY mediatool.depth_object
    ADD CONSTRAINT depth_object_object_key_key UNIQUE (object_key);

ALTER TABLE ONLY mediatool.depth_object
    ADD CONSTRAINT depth_object_pkey PRIMARY KEY (job_id, attempt, kind);

ALTER TABLE ONLY mediatool.depth_result_intent
    ADD CONSTRAINT depth_result_intent_asset_id_key UNIQUE (asset_id);

ALTER TABLE ONLY mediatool.depth_result_intent
    ADD CONSTRAINT depth_result_intent_pkey PRIMARY KEY (job_id, attempt);

ALTER TABLE ONLY mediatool.export_command
    ADD CONSTRAINT export_command_event_id_key UNIQUE (event_id);

ALTER TABLE ONLY mediatool.export_command
    ADD CONSTRAINT export_command_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY mediatool.export_job
    ADD CONSTRAINT export_job_pkey PRIMARY KEY (id);

ALTER TABLE ONLY mediatool.transcription_command
    ADD CONSTRAINT transcription_command_event_id_key UNIQUE (event_id);

ALTER TABLE ONLY mediatool.transcription_command
    ADD CONSTRAINT transcription_command_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY mediatool.transcription_job
    ADD CONSTRAINT transcription_job_pkey PRIMARY KEY (id);

ALTER TABLE ONLY operation.batch_launch
    ADD CONSTRAINT batch_launch_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY operation.batch
    ADD CONSTRAINT batch_pkey PRIMARY KEY (id);

ALTER TABLE ONLY operation.confirmation_request
    ADD CONSTRAINT confirmation_request_pkey PRIMARY KEY (org_id, actor_id, request_id);

ALTER TABLE ONLY operation.operation_event
    ADD CONSTRAINT operation_event_pkey PRIMARY KEY (id);

ALTER TABLE ONLY operation.operation_input
    ADD CONSTRAINT operation_input_pkey PRIMARY KEY (id);

ALTER TABLE ONLY operation.operation_output
    ADD CONSTRAINT operation_output_pkey PRIMARY KEY (id);

ALTER TABLE ONLY operation.operation
    ADD CONSTRAINT operation_pkey PRIMARY KEY (id);

ALTER TABLE ONLY operation.operation
    ADD CONSTRAINT operation_provider_request_key_key UNIQUE (provider_request_key);

ALTER TABLE ONLY operation.operation
    ADD CONSTRAINT operation_workflow_id_key UNIQUE (workflow_id);

ALTER TABLE ONLY operation.prompt_resolution_receipt
    ADD CONSTRAINT prompt_resolution_receipt_pkey PRIMARY KEY (actor_id, request_key);

ALTER TABLE ONLY operation.prompt_submission
    ADD CONSTRAINT prompt_submission_actor_id_project_id_owner_key_epoch_key UNIQUE (actor_id, project_id, owner_key, epoch);

ALTER TABLE ONLY operation.prompt_submission
    ADD CONSTRAINT prompt_submission_confirm_key_key UNIQUE (confirm_key);

ALTER TABLE ONLY operation.prompt_submission
    ADD CONSTRAINT prompt_submission_operation_id_key UNIQUE (operation_id);

ALTER TABLE ONLY operation.prompt_submission
    ADD CONSTRAINT prompt_submission_pkey PRIMARY KEY (id);

ALTER TABLE ONLY operation.prompt_submission_slot
    ADD CONSTRAINT prompt_submission_slot_pkey PRIMARY KEY (actor_id, project_id, owner_key);

ALTER TABLE ONLY operation.provider_binding
    ADD CONSTRAINT provider_binding_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY operation.provider_call
    ADD CONSTRAINT provider_call_pkey PRIMARY KEY (id, create_time);

ALTER TABLE ONLY operation.provider_credential_binding
    ADD CONSTRAINT provider_credential_binding_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY operation.provider_result
    ADD CONSTRAINT provider_result_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY operation.provider_trial
    ADD CONSTRAINT provider_trial_pkey PRIMARY KEY (operation_id);

ALTER TABLE ONLY operation.quote_request
    ADD CONSTRAINT quote_request_pkey PRIMARY KEY (org_id, actor_id, request_id);

ALTER TABLE ONLY operation.batch
    ADD CONSTRAINT uq_batch_project_id UNIQUE (project_id, id);

ALTER TABLE ONLY operation.operation_input
    ADD CONSTRAINT uq_operation_input_natural UNIQUE (operation_id, seq_no);

ALTER TABLE ONLY operation.operation_output
    ADD CONSTRAINT uq_operation_output UNIQUE (operation_id, seq_no);

ALTER TABLE ONLY operation.operation
    ADD CONSTRAINT uq_operation_project_id UNIQUE (project_id, id);

ALTER TABLE ONLY script.action_line
    ADD CONSTRAINT action_line_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.action_line
    ADD CONSTRAINT action_line_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.action_line
    ADD CONSTRAINT action_line_scene_id_line_key_key UNIQUE (scene_id, line_key);

ALTER TABLE ONLY script.command
    ADD CONSTRAINT command_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY script.command_result
    ADD CONSTRAINT command_result_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY script.command_state
    ADD CONSTRAINT command_state_id_key UNIQUE (id);

ALTER TABLE ONLY script.command_state
    ADD CONSTRAINT command_state_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY script.copy_object_intent
    ADD CONSTRAINT copy_object_intent_pkey PRIMARY KEY (target_key);

ALTER TABLE ONLY script.copy_object_intent
    ADD CONSTRAINT copy_object_intent_snapshot_id_source_key_key UNIQUE (snapshot_id, source_key);

ALTER TABLE ONLY script.copy_object_state
    ADD CONSTRAINT copy_object_state_pkey PRIMARY KEY (target_key);

ALTER TABLE ONLY script.copy_receipt
    ADD CONSTRAINT copy_receipt_pkey PRIMARY KEY (snapshot_id);

ALTER TABLE ONLY script.copy_snapshot
    ADD CONSTRAINT copy_snapshot_job_id_key UNIQUE (job_id);

ALTER TABLE ONLY script.copy_snapshot
    ADD CONSTRAINT copy_snapshot_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.copy_snapshot
    ADD CONSTRAINT copy_snapshot_target_project_id_key UNIQUE (target_project_id);

ALTER TABLE ONLY script.dialogue_line
    ADD CONSTRAINT dialogue_line_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.dialogue_line
    ADD CONSTRAINT dialogue_line_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.dialogue_line
    ADD CONSTRAINT dialogue_line_scene_id_line_key_key UNIQUE (scene_id, line_key);

ALTER TABLE ONLY script.episode
    ADD CONSTRAINT episode_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.episode
    ADD CONSTRAINT episode_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.episode_structure
    ADD CONSTRAINT episode_structure_episode_id_version_no_key UNIQUE (episode_id, version_no);

ALTER TABLE ONLY script.episode_structure
    ADD CONSTRAINT episode_structure_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.episode_structure
    ADD CONSTRAINT episode_structure_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.import_attempt
    ADD CONSTRAINT import_attempt_pkey PRIMARY KEY (job_id, attempt);

ALTER TABLE ONLY script.import_attempt
    ADD CONSTRAINT import_attempt_publication_key_key UNIQUE (publication_key);

ALTER TABLE ONLY script.import_command
    ADD CONSTRAINT import_command_event_id_key UNIQUE (event_id);

ALTER TABLE ONLY script.import_command
    ADD CONSTRAINT import_command_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY script.import_file
    ADD CONSTRAINT import_file_job_id_asset_id_key UNIQUE (job_id, asset_id);

ALTER TABLE ONLY script.import_file
    ADD CONSTRAINT import_file_pkey PRIMARY KEY (job_id, "position");

ALTER TABLE ONLY script.import_file_result
    ADD CONSTRAINT import_file_result_pkey PRIMARY KEY (job_id, attempt, "position");

ALTER TABLE ONLY script.import_file
    ADD CONSTRAINT import_file_source_id_key UNIQUE (source_id);

ALTER TABLE ONLY script.import_job
    ADD CONSTRAINT import_job_actor_id_request_id_key UNIQUE (actor_id, request_id);

ALTER TABLE ONLY script.import_job
    ADD CONSTRAINT import_job_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.import_job
    ADD CONSTRAINT import_job_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.import_publication
    ADD CONSTRAINT import_publication_pkey PRIMARY KEY (job_id, attempt);

ALTER TABLE ONLY script.import_state
    ADD CONSTRAINT import_state_pkey PRIMARY KEY (job_id);

ALTER TABLE ONLY script.object_intent
    ADD CONSTRAINT object_intent_pkey PRIMARY KEY (object_key);

ALTER TABLE ONLY script.object_state
    ADD CONSTRAINT object_state_pkey PRIMARY KEY (object_key);

ALTER TABLE ONLY script.project_state
    ADD CONSTRAINT project_state_pkey PRIMARY KEY (project_id);

ALTER TABLE ONLY script.request
    ADD CONSTRAINT request_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY script.review_command
    ADD CONSTRAINT review_command_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY script.scene
    ADD CONSTRAINT scene_episode_structure_id_scene_key_key UNIQUE (episode_structure_id, scene_key);

ALTER TABLE ONLY script.scene
    ADD CONSTRAINT scene_episode_structure_id_seq_no_key UNIQUE (episode_structure_id, seq_no);

ALTER TABLE ONLY script.scene
    ADD CONSTRAINT scene_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.scene
    ADD CONSTRAINT scene_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.script_source
    ADD CONSTRAINT script_source_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.script_source
    ADD CONSTRAINT script_source_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.script_source
    ADD CONSTRAINT script_source_project_id_source_lineage_id_source_revision_key UNIQUE (project_id, source_lineage_id, source_revision);

ALTER TABLE ONLY script.script_version
    ADD CONSTRAINT script_version_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.script_version
    ADD CONSTRAINT script_version_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.script_version
    ADD CONSTRAINT script_version_project_id_source_manifest_sha256_key UNIQUE (project_id, source_manifest_sha256);

ALTER TABLE ONLY script.script_version
    ADD CONSTRAINT script_version_project_id_version_no_key UNIQUE (project_id, version_no);

ALTER TABLE ONLY script.source_control
    ADD CONSTRAINT source_control_pkey PRIMARY KEY (actor_id, request_id);

ALTER TABLE ONLY script.split_confirmation
    ADD CONSTRAINT split_confirmation_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.split_confirmation
    ADD CONSTRAINT split_confirmation_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.split_confirmation
    ADD CONSTRAINT split_confirmation_version_id_revision_key UNIQUE (version_id, revision);

ALTER TABLE ONLY script.split_set
    ADD CONSTRAINT split_set_org_id_project_id_id_key UNIQUE (org_id, project_id, id);

ALTER TABLE ONLY script.split_set
    ADD CONSTRAINT split_set_pkey PRIMARY KEY (id);

ALTER TABLE ONLY script.version_head
    ADD CONSTRAINT version_head_pkey PRIMARY KEY (version_id);

ALTER TABLE ONLY script.version_source
    ADD CONSTRAINT version_source_pkey PRIMARY KEY (version_id, "position");

ALTER TABLE ONLY script.version_source
    ADD CONSTRAINT version_source_version_id_source_id_key UNIQUE (version_id, source_id);

ALTER TABLE ONLY workspace.creation_scope
    ADD CONSTRAINT creation_scope_physical_unique UNIQUE (id, physical_scope_id);

ALTER TABLE ONLY workspace.creation_scope
    ADD CONSTRAINT creation_scope_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.organization
    ADD CONSTRAINT organization_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.project_activity
    ADD CONSTRAINT project_activity_pkey PRIMARY KEY (project_id);

ALTER TABLE ONLY workspace.project_change_command
    ADD CONSTRAINT project_change_command_actor_id_idem_key_key UNIQUE (actor_id, idem_key);

ALTER TABLE ONLY workspace.project_change_command
    ADD CONSTRAINT project_change_command_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.project_copy_command
    ADD CONSTRAINT project_copy_command_actor_id_idem_key_key UNIQUE (actor_id, idem_key);

ALTER TABLE ONLY workspace.project_copy_command
    ADD CONSTRAINT project_copy_command_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_actor_id_idem_key_key UNIQUE (actor_id, idem_key);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_target_project_id_key UNIQUE (target_project_id);

ALTER TABLE ONLY workspace.project_creation_receipt
    ADD CONSTRAINT project_creation_receipt_pkey PRIMARY KEY (actor_id, idem_key);

ALTER TABLE ONLY workspace.project_folder_command
    ADD CONSTRAINT project_folder_command_actor_id_idem_key_key UNIQUE (actor_id, idem_key);

ALTER TABLE ONLY workspace.project_folder_command
    ADD CONSTRAINT project_folder_command_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.project_folder
    ADD CONSTRAINT project_folder_id_org_id_actor_id_key UNIQUE (id, org_id, actor_id);

ALTER TABLE ONLY workspace.project_folder
    ADD CONSTRAINT project_folder_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.project_folder_placement
    ADD CONSTRAINT project_folder_placement_pkey PRIMARY KEY (actor_id, project_id);

ALTER TABLE ONLY workspace.project
    ADD CONSTRAINT project_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.prompt_customization
    ADD CONSTRAINT prompt_customization_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.prompt_draft
    ADD CONSTRAINT prompt_draft_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.prompt_draft_receipt
    ADD CONSTRAINT prompt_draft_receipt_pkey PRIMARY KEY (actor_id, request_key);

ALTER TABLE ONLY workspace.style_preset
    ADD CONSTRAINT style_preset_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.team_member
    ADD CONSTRAINT team_member_pkey PRIMARY KEY (team_id, user_id);

ALTER TABLE ONLY workspace.team
    ADD CONSTRAINT team_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace.prompt_customization
    ADD CONSTRAINT uq_prompt_customization_owner_operation UNIQUE (org_id, owner_id, operation);

CREATE INDEX ix_audit_action ON ONLY audit.audit_log USING btree (action, create_time DESC);

CREATE INDEX ix_audit_org_time ON ONLY audit.audit_log USING btree (org_id, create_time DESC, id DESC);

CREATE INDEX ix_audit_project_time ON ONLY audit.audit_log USING btree (project_id, create_time DESC);

CREATE INDEX character_project_page ON bible."character" USING btree (org_id, project_id, created_at, id);

CREATE INDEX location_project_page ON bible.location USING btree (org_id, project_id, created_at, id);

CREATE UNIQUE INDEX look_one_default ON bible.look_version USING btree (character_version_id) WHERE is_default;

CREATE INDEX prop_project_page ON bible.prop USING btree (org_id, project_id, created_at, id);

CREATE INDEX ix_ledger_episode ON billing.ledger_entry USING btree (episode_id) WHERE (episode_id IS NOT NULL);

CREATE INDEX ix_ledger_project_time ON billing.ledger_entry USING btree (project_id, create_time);

CREATE INDEX ix_reservation_held ON billing.reservation USING btree (project_id) WHERE (status = 'held'::text);

CREATE INDEX ix_canvas_document_project ON canvas.document USING btree (project_id) WHERE (NOT is_delete);
CREATE INDEX ix_canvas_document_asset_kind ON canvas.document(kind,update_time DESC,id DESC) WHERE NOT is_delete;

CREATE INDEX ix_canvas_node_doc ON canvas.node USING btree (document_id);

CREATE INDEX ix_model_profile_provider_not_deleted ON catalog.model_profile USING btree (provider_id) WHERE (NOT is_delete);

CREATE INDEX ix_price_rule_effective ON catalog.price_rule_version USING btree (model_profile_id, effective_from DESC);

CREATE UNIQUE INDEX uq_provider_credential_active ON catalog.provider_credential USING btree (provider_id) WHERE ((status = 'active'::text) AND (NOT is_delete));

CREATE INDEX auth_challenge_email_idx ON identity.auth_challenge USING btree (email_key, purpose, created_at DESC);

CREATE INDEX auth_challenge_expiry_idx ON identity.auth_challenge USING btree (expires_at);

CREATE INDEX auth_challenge_operation_idx ON identity.auth_challenge USING btree (operation_id, purpose);

CREATE UNIQUE INDEX authority_proposal_platform_pending_idx ON identity.authority_proposal USING btree (target_user_id) WHERE ((kind = 'platform_grant'::text) AND (status = 'pending'::text));

CREATE INDEX authority_proposal_target_idx ON identity.authority_proposal USING btree (target_user_id, status, expires_at);

CREATE INDEX authority_proposal_team_idx ON identity.authority_proposal USING btree (team_id, status);

CREATE UNIQUE INDEX authority_proposal_team_pending_idx ON identity.authority_proposal USING btree (team_id) WHERE ((kind = ANY (ARRAY['team_transfer'::text, 'platform_takeover'::text])) AND (status = 'pending'::text));

CREATE INDEX directory_export_actor_idx ON identity.directory_export USING btree (actor_id, created_at DESC, id);

CREATE INDEX directory_export_work_idx ON identity.directory_export USING btree (status, expires_at, created_at, id);

CREATE INDEX directory_export_storage_idx ON identity.directory_export USING btree (storage_profile_id, status, expires_at) WHERE (private_object_id IS NOT NULL);

CREATE INDEX idx_user_directory ON identity."user" USING btree (org_id, create_time DESC, id DESC) WHERE (NOT is_delete);

CREATE UNIQUE INDEX invitation_pending_account_idx ON identity.invitation USING btree (email_key) WHERE ((kind = 'account'::text) AND (status = 'pending'::text));

CREATE UNIQUE INDEX invitation_pending_team_idx ON identity.invitation USING btree (team_id, email_key) WHERE ((kind = 'team'::text) AND (status = 'pending'::text));

CREATE INDEX invitation_pending_canvas_expiration_idx ON identity.invitation (expires_at, id) WHERE status = 'pending' AND link_secret IS NOT NULL;

CREATE INDEX mail_delivery_pending_idx ON identity.mail_delivery USING btree (status, next_attempt_at, event_id);

CREATE INDEX security_event_team_idx ON identity.security_event USING btree (team_id, created_at DESC, id);

CREATE INDEX security_event_time_idx ON identity.security_event USING btree (created_at DESC, id);

CREATE INDEX security_event_user_idx ON identity.security_event USING btree (target_user_id, created_at DESC, id);

CREATE UNIQUE INDEX session_refresh_one_active_idx ON identity.session_refresh_token USING btree (session_id) WHERE ((consumed_at IS NULL) AND (revoked_at IS NULL));

CREATE INDEX session_refresh_replay_cleanup_idx ON identity.session_refresh_token USING btree (replay_until, id) WHERE (receipt_ciphertext IS NOT NULL);

CREATE UNIQUE INDEX uq_user_login_global ON identity."user" USING btree (lower(btrim((login_name)::text))) WHERE (NOT is_delete);

CREATE UNIQUE INDEX uq_user_login_name ON identity."user" USING btree (org_id, login_name) WHERE (NOT is_delete);

CREATE UNIQUE INDEX user_email_key_unique ON identity."user" USING btree (email_key) WHERE (email_key IS NOT NULL);

CREATE INDEX user_platform_directory_idx ON identity."user" USING btree (create_time DESC, id DESC);

CREATE INDEX user_platform_role_idx ON identity."user" USING btree (platform_role, status);

CREATE INDEX user_platform_status_idx ON identity."user" USING btree (status, create_time DESC, id DESC);

CREATE INDEX user_session_account_idx ON identity.user_session USING btree (account_id);

CREATE INDEX user_session_activity_idx ON identity.user_session USING btree (account_id, last_active_at DESC, id);

CREATE INDEX user_session_live_idx ON identity.user_session USING btree (account_id, id) WHERE (revoked_at IS NULL);

CREATE INDEX ix_outbox_credential_test_request ON infra.outbox
    (partition_key, (payload #>> '{data,request_id}'))
    WHERE payload #>> '{data,action}' = 'credential.tested';

CREATE INDEX ix_outbox_pending ON ONLY infra.outbox USING btree (next_attempt_at, create_time, id)
    WHERE (published_at IS NULL AND dead_lettered_at IS NULL);

CREATE INDEX ix_outbox_published_retention ON ONLY infra.outbox USING btree (published_at, create_time, id) WHERE (published_at IS NOT NULL);

CREATE INDEX ix_processed_event_create_time ON infra.processed_event USING btree (create_time, id);

CREATE INDEX ix_media_name_trgm ON media.media_asset USING gin (file_name public.gin_trgm_ops);

CREATE INDEX ix_media_project_kind ON media.media_asset USING btree (project_id, kind, create_time DESC) WHERE (NOT is_delete);

CREATE INDEX ix_media_sha256 ON media.media_asset USING btree (project_id, sha256) WHERE (NOT is_delete);

CREATE INDEX library_item_folder ON media.library_item USING btree (library_id, folder_id, catalog_state, id);

CREATE INDEX library_item_scoped_order ON media.library_item USING btree (library_id, catalog_state, update_time DESC, id);

CREATE INDEX library_item_search ON media.library_item USING gin (title public.gin_trgm_ops);

CREATE UNIQUE INDEX library_personal_scope ON media.library USING btree (org_id, personal_actor_id) WHERE (kind = 'personal'::text);

CREATE UNIQUE INDEX library_project_scope ON media.library USING btree (project_id) WHERE (kind = 'project'::text);

CREATE INDEX media_personal_current ON media.media_asset USING btree (personal_org_id, personal_actor_id, update_time DESC, id) WHERE ((project_id IS NULL) AND (NOT is_delete));

CREATE INDEX object_location_cleanup_idx ON media.object_location USING btree (state, updated_at) WHERE (state = ANY (ARRAY['reserved'::text, 'present'::text, 'delete_pending'::text, 'unknown'::text]));

CREATE INDEX package_actor_jobs ON media.package_job USING btree (org_id, actor_id, created_at DESC, id);

CREATE UNIQUE INDEX package_library_active ON media.package_job USING btree (library_id) WHERE (status = 'needs_reconciliation'::text);

CREATE INDEX package_project_work ON media.package_job USING btree (project_id, status);

CREATE INDEX purge_actor_jobs ON media.purge_job USING btree (org_id, actor_id, created_at DESC, id);

CREATE INDEX purge_project_work ON media.purge_job USING btree (project_id, status);

CREATE UNIQUE INDEX purge_reserved_item ON media.purge_item USING btree (item_id) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text, 'needs_reconciliation'::text, 'succeeded'::text]));

CREATE INDEX storage_work_open_profile_idx ON media.storage_work_intent USING btree (profile_id, state);

CREATE INDEX transfer_actor_jobs ON media.transfer_job USING btree (org_id, actor_id, created_at DESC, id);

CREATE INDEX transfer_source_work ON media.transfer_job USING btree (source_project_id, status);

CREATE INDEX transfer_target_work ON media.transfer_job USING btree (target_project_id, status);

CREATE INDEX depth_job_project_source ON mediatool.depth_job USING btree (project_id, canvas_id, node_id, id DESC);

CREATE INDEX export_job_project_source ON mediatool.export_job USING btree (project_id, canvas_id, node_id, id DESC);

CREATE INDEX transcription_job_project_source ON mediatool.transcription_job USING btree (project_id, canvas_id, node_id, id DESC);

CREATE INDEX ix_batch_launch_active_project ON operation.batch_launch USING btree (project_id) WHERE (state = 'active'::text);

CREATE INDEX ix_batch_launch_active_provider ON operation.batch_launch USING btree (provider_id) WHERE ((state = 'active'::text) AND (provider_id IS NOT NULL));

CREATE INDEX ix_batch_quoted ON operation.batch USING btree (create_time, id) WHERE ((status = 'quoted'::text) AND (NOT is_delete));

CREATE INDEX ix_batch_starter_confirmed ON operation.batch USING btree (update_time, id) WHERE ((status = 'confirmed'::text) AND (NOT is_delete));

CREATE INDEX ix_operation_batch_active ON operation.operation USING btree (batch_id, status) WHERE ((batch_id IS NOT NULL) AND (NOT is_delete));

CREATE INDEX ix_operation_canvas_source ON operation.operation USING btree (((source_context ->> 'canvas_id'::text)), ((source_context ->> 'node_id'::text)), create_time DESC) WHERE ((source_context IS NOT NULL) AND (NOT is_delete));

CREATE INDEX ix_operation_due_quote ON operation.operation USING btree (quote_expires_at, id) WHERE ((status = 'quoted'::text) AND (NOT is_delete));

CREATE INDEX ix_operation_event_op ON operation.operation_event USING btree (operation_id, create_time);

CREATE INDEX ix_operation_inflight ON operation.operation USING btree (status, started_at) WHERE (status = ANY (ARRAY['submitting'::text, 'submitted'::text, 'unknown'::text, 'reconciling'::text, 'manual'::text, 'ingesting'::text]));

CREATE INDEX ix_operation_live_batch_status ON operation.operation USING btree (batch_id, status) WHERE ((batch_id IS NOT NULL) AND (NOT is_delete));

CREATE INDEX ix_operation_output_project_media ON operation.operation_output USING btree (project_id, media_asset_id) WHERE ((media_asset_id IS NOT NULL) AND (NOT is_delete));

CREATE INDEX ix_operation_project_status ON operation.operation USING btree (project_id, status, create_time DESC);

CREATE INDEX ix_operation_reuse ON operation.operation USING btree (project_id, input_hash) WHERE (status = 'completed'::text);

CREATE INDEX ix_operation_canvas_billing_target ON operation.operation (project_id, (source_context->>'canvas_id'), (source_context->>'node_id'), (CASE WHEN source_context ? 'shot_id' THEN 'shot/' || (source_context->>'shot_id') ELSE COALESCE(source_context->>'row_id','') END)) WHERE NOT is_delete AND source_context IS NOT NULL;

CREATE INDEX ix_operation_target ON operation.operation USING btree (target_type, target_id, create_time DESC);

CREATE INDEX ix_provider_call_operation ON ONLY operation.provider_call USING btree (operation_id, create_time);

CREATE UNIQUE INDEX script_episode_active_seq ON script.episode USING btree (split_set_id, seq_no) WHERE (NOT is_delete);

CREATE INDEX script_source_project ON script.script_source USING btree (org_id, project_id, created_at, id);

CREATE INDEX script_version_content ON script.script_version USING btree (project_id, content_hash);

CREATE INDEX script_version_document ON script.script_version USING btree (project_id, document_sha256);

CREATE UNIQUE INDEX creation_scope_personal_unique ON workspace.creation_scope USING btree (owner_user_id) WHERE (owner_user_id IS NOT NULL);

CREATE UNIQUE INDEX creation_scope_team_unique ON workspace.creation_scope USING btree (team_id) WHERE (team_id IS NOT NULL);

CREATE INDEX ix_project_copy_org_recent ON workspace.project_copy_job USING btree (org_id, create_time DESC, id DESC);

CREATE INDEX ix_project_copy_source_active ON workspace.project_copy_job USING btree (source_project_id, status) WHERE (status <> ALL (ARRAY['succeeded'::text, 'cancelled'::text]));

CREATE INDEX ix_project_folder_actor_recent ON workspace.project_folder USING btree (org_id, actor_id, update_time DESC, id DESC) WHERE (NOT is_delete);

CREATE INDEX ix_project_folder_members ON workspace.project_folder_placement USING btree (org_id, actor_id, folder_id, project_id);

CREATE INDEX ix_project_org_status ON workspace.project USING btree (org_id, status, update_time DESC) WHERE (NOT is_delete);

CREATE INDEX project_activity_recent_idx ON workspace.project_activity USING btree (modified_at DESC, project_id DESC);

CREATE INDEX project_copy_scope_idx ON workspace.project_copy_job USING btree (owner_scope_id, source_project_id, create_time DESC, id DESC);

CREATE INDEX project_folder_scope_actor_idx ON workspace.project_folder USING btree (owner_scope_id, actor_id, update_time DESC, id DESC);

CREATE INDEX project_owner_scope_idx ON workspace.project USING btree (owner_scope_id, is_delete, update_time DESC, id DESC);

CREATE INDEX project_owner_updated ON workspace.project USING btree (org_id, owner_id, update_time DESC, id DESC) WHERE (NOT is_delete);

CREATE INDEX prompt_draft_owner ON workspace.prompt_draft USING btree (project_id, actor_id, id);

CREATE INDEX style_preset_owner_scope_idx ON workspace.style_preset USING btree (owner_scope_id, is_delete);

CREATE INDEX team_creator_idx ON workspace.team USING btree (created_by, status);

CREATE INDEX team_member_admin_idx ON workspace.team_member USING btree (team_id, role, status);

CREATE INDEX team_member_directory_idx ON workspace.team_member USING btree (team_id, status, joined_at DESC, user_id DESC);

CREATE INDEX team_member_user_idx ON workspace.team_member USING btree (user_id, status, team_id);

CREATE INDEX team_status_idx ON workspace.team USING btree (status, create_time DESC, id DESC);

CREATE TRIGGER audit_log_append_only BEFORE DELETE OR UPDATE ON audit.audit_log FOR EACH ROW EXECUTE FUNCTION audit.reject_audit_mutation();

CREATE TRIGGER trg_budget_update_time BEFORE UPDATE ON billing.budget FOR EACH ROW EXECUTE FUNCTION billing.set_budget_update_time();

CREATE TRIGGER trg_ledger_entry_append_only BEFORE DELETE OR UPDATE ON billing.ledger_entry FOR EACH ROW EXECUTE FUNCTION billing.keep_ledger_entry_append_only();

CREATE TRIGGER keep_object_location_id BEFORE UPDATE ON media.media_asset FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('object_location_id');

CREATE TRIGGER keep_object_location_id BEFORE UPDATE ON media.package_object FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('object_location_id');

CREATE TRIGGER keep_object_location_id BEFORE UPDATE ON media.purge_object FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('object_location_id');

CREATE TRIGGER keep_object_location_id BEFORE UPDATE ON media.rendition FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('object_location_id');

CREATE TRIGGER keep_source_location_id BEFORE UPDATE ON media.project_copy_object FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('source_location_id');

CREATE TRIGGER keep_source_location_id BEFORE UPDATE ON media.transfer_object FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('source_location_id');


CREATE TRIGGER keep_storage_evidence BEFORE DELETE OR UPDATE ON media.storage_bucket_evidence FOR EACH ROW EXECUTE FUNCTION media.keep_storage_evidence();

CREATE TRIGGER keep_storage_evidence BEFORE DELETE OR UPDATE ON media.storage_config_revision FOR EACH ROW EXECUTE FUNCTION media.keep_storage_evidence();


CREATE TRIGGER keep_storage_evidence BEFORE DELETE OR UPDATE ON media.storage_probe_evidence FOR EACH ROW EXECUTE FUNCTION media.keep_storage_evidence();

CREATE TRIGGER keep_storage_identity BEFORE UPDATE ON media.object_location FOR EACH ROW EXECUTE FUNCTION media.keep_storage_identity();


CREATE TRIGGER keep_storage_identity BEFORE DELETE OR UPDATE ON media.storage_profile FOR EACH ROW EXECUTE FUNCTION media.keep_storage_identity();

CREATE TRIGGER keep_storage_probe_intent BEFORE UPDATE ON media.storage_probe_intent FOR EACH ROW EXECUTE FUNCTION media.keep_storage_probe_intent();

CREATE TRIGGER keep_storage_work BEFORE UPDATE ON media.object_location FOR EACH ROW EXECUTE FUNCTION media.keep_storage_work();

CREATE TRIGGER keep_storage_work BEFORE UPDATE ON media.storage_work_intent FOR EACH ROW EXECUTE FUNCTION media.keep_storage_work();

CREATE TRIGGER keep_storage_write_deadline BEFORE UPDATE ON media.object_location FOR EACH ROW EXECUTE FUNCTION media.keep_storage_write_deadline();

CREATE TRIGGER keep_target_location_id BEFORE UPDATE ON media.project_copy_object FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('target_location_id');

CREATE TRIGGER keep_target_location_id BEFORE UPDATE ON media.transfer_object FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('target_location_id');

CREATE TRIGGER keep_upload_admission BEFORE UPDATE ON media.upload_admission FOR EACH ROW EXECUTE FUNCTION media.keep_upload_admission();

CREATE TRIGGER library_command_immutable BEFORE DELETE OR UPDATE ON media.library_command FOR EACH ROW EXECUTE FUNCTION media.reject_library_command_mutation();

CREATE TRIGGER library_item_scope BEFORE INSERT OR UPDATE ON media.library_item FOR EACH ROW EXECUTE FUNCTION media.check_library_asset_scope();

CREATE TRIGGER package_command_immutable BEFORE DELETE OR UPDATE ON media.package_command FOR EACH ROW EXECUTE FUNCTION media.reject_package_command_mutation();

CREATE TRIGGER package_frozen_immutable BEFORE UPDATE ON media.package_job FOR EACH ROW EXECUTE FUNCTION media.reject_package_frozen_mutation();

CREATE TRIGGER package_scope BEFORE INSERT ON media.package_job FOR EACH ROW EXECUTE FUNCTION media.check_package_scope();

CREATE TRIGGER purge_command_immutable BEFORE DELETE OR UPDATE ON media.purge_command FOR EACH ROW EXECUTE FUNCTION media.reject_purge_command_mutation();

CREATE TRIGGER purge_scope BEFORE INSERT ON media.purge_job FOR EACH ROW EXECUTE FUNCTION media.check_purge_scope();

CREATE TRIGGER transfer_command_immutable BEFORE DELETE OR UPDATE ON media.transfer_command FOR EACH ROW EXECUTE FUNCTION media.reject_transfer_command_mutation();

CREATE TRIGGER transfer_ownership_immutable BEFORE UPDATE ON media.transfer_job FOR EACH ROW EXECUTE FUNCTION media.protect_transfer_ownership();

CREATE TRIGGER transfer_scope BEFORE INSERT ON media.transfer_job FOR EACH ROW EXECUTE FUNCTION media.check_transfer_scope();

CREATE TRIGGER upload_request_scope_guard BEFORE INSERT ON media.upload_request FOR EACH ROW EXECUTE FUNCTION media.check_upload_receipt_scope();

CREATE TRIGGER keep_object_location_id BEFORE UPDATE ON mediatool.depth_object FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('object_location_id');

CREATE TRIGGER keep_object_location_id BEFORE UPDATE ON script.object_intent FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('object_location_id');

CREATE TRIGGER keep_object_location_id BEFORE UPDATE ON script.object_state FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('object_location_id');

CREATE TRIGGER project_change_command_immutable BEFORE DELETE OR UPDATE ON workspace.project_change_command FOR EACH ROW EXECUTE FUNCTION workspace.reject_project_change_command_mutation();

CREATE TRIGGER project_copy_scope_binding BEFORE INSERT OR UPDATE ON workspace.project_copy_job FOR EACH ROW EXECUTE FUNCTION workspace.validate_secondary_scope();

CREATE TRIGGER project_folder_command_immutable BEFORE DELETE OR UPDATE ON workspace.project_folder_command FOR EACH ROW EXECUTE FUNCTION workspace.reject_project_folder_command_mutation();

CREATE TRIGGER project_folder_placement_scope_binding BEFORE INSERT OR UPDATE ON workspace.project_folder_placement FOR EACH ROW EXECUTE FUNCTION workspace.validate_secondary_scope();

CREATE TRIGGER trg_project_protect_update BEFORE UPDATE ON workspace.project FOR EACH ROW EXECUTE FUNCTION workspace.protect_project_update();

CREATE TRIGGER trg_style_preset_update_time BEFORE UPDATE ON workspace.style_preset FOR EACH ROW EXECUTE FUNCTION workspace.set_style_preset_update_time();

ALTER TABLE ONLY bible.character_confirmation
    ADD CONSTRAINT character_confirmation_org_id_project_id_entry_id_fkey FOREIGN KEY (org_id, project_id, entry_id) REFERENCES bible."character"(org_id, project_id, id);

ALTER TABLE ONLY bible.character_confirmation
    ADD CONSTRAINT character_confirmation_org_id_project_id_version_id_fkey FOREIGN KEY (org_id, project_id, version_id) REFERENCES bible.character_version(org_id, project_id, id);

ALTER TABLE ONLY bible."character"
    ADD CONSTRAINT character_confirmed_version_fk FOREIGN KEY (org_id, project_id, confirmed_version_id) REFERENCES bible.character_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible."character"
    ADD CONSTRAINT character_current_version_fk FOREIGN KEY (org_id, project_id, current_version_id) REFERENCES bible.character_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible."character"
    ADD CONSTRAINT character_redirect_fk FOREIGN KEY (org_id, project_id, redirect_id) REFERENCES bible."character"(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.character_redirect
    ADD CONSTRAINT character_redirect_org_id_project_id_source_id_fkey FOREIGN KEY (org_id, project_id, source_id) REFERENCES bible."character"(org_id, project_id, id);

ALTER TABLE ONLY bible.character_redirect
    ADD CONSTRAINT character_redirect_org_id_project_id_source_version_id_fkey FOREIGN KEY (org_id, project_id, source_version_id) REFERENCES bible.character_version(org_id, project_id, id);

ALTER TABLE ONLY bible.character_redirect
    ADD CONSTRAINT character_redirect_org_id_project_id_target_id_fkey FOREIGN KEY (org_id, project_id, target_id) REFERENCES bible."character"(org_id, project_id, id);

ALTER TABLE ONLY bible.character_redirect
    ADD CONSTRAINT character_redirect_org_id_project_id_target_version_id_fkey FOREIGN KEY (org_id, project_id, target_version_id) REFERENCES bible.character_version(org_id, project_id, id);

ALTER TABLE ONLY bible.character_split
    ADD CONSTRAINT character_split_org_id_project_id_source_id_fkey FOREIGN KEY (org_id, project_id, source_id) REFERENCES bible."character"(org_id, project_id, id);

ALTER TABLE ONLY bible.character_split
    ADD CONSTRAINT character_split_org_id_project_id_source_version_id_fkey FOREIGN KEY (org_id, project_id, source_version_id) REFERENCES bible.character_version(org_id, project_id, id);

ALTER TABLE ONLY bible.character_split
    ADD CONSTRAINT character_split_org_id_project_id_target_id_fkey FOREIGN KEY (org_id, project_id, target_id) REFERENCES bible."character"(org_id, project_id, id);

ALTER TABLE ONLY bible.character_split
    ADD CONSTRAINT character_split_org_id_project_id_target_version_id_fkey FOREIGN KEY (org_id, project_id, target_version_id) REFERENCES bible.character_version(org_id, project_id, id);

ALTER TABLE ONLY bible.character_version
    ADD CONSTRAINT character_version_org_id_project_id_entry_id_fkey FOREIGN KEY (org_id, project_id, entry_id) REFERENCES bible."character"(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.character_version
    ADD CONSTRAINT character_version_org_id_project_id_previous_id_fkey FOREIGN KEY (org_id, project_id, previous_id) REFERENCES bible.character_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.copy_cleanup_receipt
    ADD CONSTRAINT copy_cleanup_receipt_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES bible.copy_snapshot(id);

ALTER TABLE ONLY bible.copy_receipt
    ADD CONSTRAINT copy_receipt_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES bible.copy_snapshot(id);

ALTER TABLE ONLY bible.copy_transfer_receipt
    ADD CONSTRAINT copy_transfer_receipt_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES bible.copy_snapshot(id);

ALTER TABLE ONLY bible.location_confirmation
    ADD CONSTRAINT location_confirmation_org_id_project_id_entry_id_fkey FOREIGN KEY (org_id, project_id, entry_id) REFERENCES bible.location(org_id, project_id, id);

ALTER TABLE ONLY bible.location_confirmation
    ADD CONSTRAINT location_confirmation_org_id_project_id_version_id_fkey FOREIGN KEY (org_id, project_id, version_id) REFERENCES bible.location_version(org_id, project_id, id);

ALTER TABLE ONLY bible.location
    ADD CONSTRAINT location_confirmed_version_fk FOREIGN KEY (org_id, project_id, confirmed_version_id) REFERENCES bible.location_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.location
    ADD CONSTRAINT location_current_version_fk FOREIGN KEY (org_id, project_id, current_version_id) REFERENCES bible.location_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.location_version
    ADD CONSTRAINT location_version_org_id_project_id_entry_id_fkey FOREIGN KEY (org_id, project_id, entry_id) REFERENCES bible.location(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.location_version
    ADD CONSTRAINT location_version_org_id_project_id_previous_id_fkey FOREIGN KEY (org_id, project_id, previous_id) REFERENCES bible.location_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.look
    ADD CONSTRAINT look_org_id_project_id_character_id_fkey FOREIGN KEY (org_id, project_id, character_id) REFERENCES bible."character"(org_id, project_id, id);

ALTER TABLE ONLY bible.look_version
    ADD CONSTRAINT look_version_org_id_project_id_character_version_id_fkey FOREIGN KEY (org_id, project_id, character_version_id) REFERENCES bible.character_version(org_id, project_id, id);

ALTER TABLE ONLY bible.look_version
    ADD CONSTRAINT look_version_org_id_project_id_look_id_fkey FOREIGN KEY (org_id, project_id, look_id) REFERENCES bible.look(org_id, project_id, id);

ALTER TABLE ONLY bible.prop_confirmation
    ADD CONSTRAINT prop_confirmation_org_id_project_id_entry_id_fkey FOREIGN KEY (org_id, project_id, entry_id) REFERENCES bible.prop(org_id, project_id, id);

ALTER TABLE ONLY bible.prop_confirmation
    ADD CONSTRAINT prop_confirmation_org_id_project_id_version_id_fkey FOREIGN KEY (org_id, project_id, version_id) REFERENCES bible.prop_version(org_id, project_id, id);

ALTER TABLE ONLY bible.prop
    ADD CONSTRAINT prop_confirmed_version_fk FOREIGN KEY (org_id, project_id, confirmed_version_id) REFERENCES bible.prop_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.prop
    ADD CONSTRAINT prop_current_version_fk FOREIGN KEY (org_id, project_id, current_version_id) REFERENCES bible.prop_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.prop_version
    ADD CONSTRAINT prop_version_org_id_project_id_entry_id_fkey FOREIGN KEY (org_id, project_id, entry_id) REFERENCES bible.prop(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.prop_version
    ADD CONSTRAINT prop_version_org_id_project_id_previous_id_fkey FOREIGN KEY (org_id, project_id, previous_id) REFERENCES bible.prop_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY bible.reference_version
    ADD CONSTRAINT reference_version_org_id_project_id_look_version_id_fkey FOREIGN KEY (org_id, project_id, look_version_id) REFERENCES bible.look_version(org_id, project_id, id);

ALTER TABLE ONLY bible.voice_version
    ADD CONSTRAINT voice_version_org_id_project_id_character_version_id_fkey FOREIGN KEY (org_id, project_id, character_version_id) REFERENCES bible.character_version(org_id, project_id, id);

ALTER TABLE ONLY billing.reservation
    ADD CONSTRAINT fk_reservation_operation_project FOREIGN KEY (project_id, operation_id) REFERENCES operation.operation(project_id, id);

ALTER TABLE ONLY billing.reservation
    ADD CONSTRAINT reservation_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY canvas.command_log
    ADD CONSTRAINT command_log_document_id_fkey FOREIGN KEY (document_id) REFERENCES canvas.document(id);

ALTER TABLE ONLY canvas.document
    ADD CONSTRAINT document_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY canvas.edge
    ADD CONSTRAINT edge_document_id_fkey FOREIGN KEY (document_id) REFERENCES canvas.document(id);

ALTER TABLE ONLY canvas.edge
    ADD CONSTRAINT edge_document_id_source_node_id_fkey FOREIGN KEY (document_id, source_node_id) REFERENCES canvas.node(document_id, id);

ALTER TABLE ONLY canvas.edge
    ADD CONSTRAINT edge_document_id_target_node_id_fkey FOREIGN KEY (document_id, target_node_id) REFERENCES canvas.node(document_id, id);

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT fk_canvas_node_parent FOREIGN KEY (document_id, parent_id) REFERENCES canvas.node(document_id, id) DEFERRABLE INITIALLY DEFERRED NOT VALID;

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT node_document_id_fkey FOREIGN KEY (document_id) REFERENCES canvas.document(id);

ALTER TABLE ONLY canvas.node_input
    ADD CONSTRAINT node_input_created_by_fkey FOREIGN KEY (created_by) REFERENCES identity."user"(id);

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT node_input_head_fk FOREIGN KEY (id, input_revision) REFERENCES canvas.node_input(node_id, input_revision) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY canvas.node_input
    ADD CONSTRAINT node_input_node_id_fkey FOREIGN KEY (node_id) REFERENCES canvas.node(id) ON DELETE CASCADE;

ALTER TABLE ONLY canvas.project_copy_receipt
    ADD CONSTRAINT project_copy_receipt_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES canvas.project_copy_snapshot(id);

ALTER TABLE ONLY canvas.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_job_id_fkey FOREIGN KEY (job_id) REFERENCES workspace.project_copy_job(id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY canvas.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY canvas.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_source_project_id_fkey FOREIGN KEY (source_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY canvas.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_target_project_id_fkey FOREIGN KEY (target_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY canvas.save_receipt
    ADD CONSTRAINT save_receipt_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY canvas.save_receipt
    ADD CONSTRAINT save_receipt_document_id_fkey FOREIGN KEY (document_id) REFERENCES canvas.document(id) ON DELETE CASCADE;

ALTER TABLE ONLY catalog.capability_default
    ADD CONSTRAINT capability_default_capability_fkey FOREIGN KEY (capability) REFERENCES catalog.capability(key);

ALTER TABLE ONLY catalog.capability_default
    ADD CONSTRAINT capability_default_release_id_fkey FOREIGN KEY (release_id) REFERENCES catalog.model_release(id);

ALTER TABLE ONLY catalog.model_profile
    ADD CONSTRAINT fk_model_profile_current_version FOREIGN KEY (id, current_version_id) REFERENCES catalog.model_profile_version(model_profile_id, id);

ALTER TABLE ONLY catalog.model_profile
    ADD CONSTRAINT model_active_release_fk FOREIGN KEY (id, active_release_id) REFERENCES catalog.model_release(model_id, id);

ALTER TABLE ONLY catalog.model_candidate
    ADD CONSTRAINT model_candidate_check_id_fkey FOREIGN KEY (check_id) REFERENCES catalog.provider_check(id);

ALTER TABLE ONLY catalog.model_profile
    ADD CONSTRAINT model_profile_capability_fkey FOREIGN KEY (capability) REFERENCES catalog.capability(key);

ALTER TABLE ONLY catalog.model_profile
    ADD CONSTRAINT model_profile_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES catalog.provider(id);

ALTER TABLE ONLY catalog.model_profile_version
    ADD CONSTRAINT model_profile_version_model_profile_id_fkey FOREIGN KEY (model_profile_id) REFERENCES catalog.model_profile(id);

ALTER TABLE ONLY catalog.model_release
    ADD CONSTRAINT model_release_config_version_id_fkey FOREIGN KEY (config_version_id) REFERENCES catalog.provider_config_version(id);

ALTER TABLE ONLY catalog.model_release
    ADD CONSTRAINT model_release_model_id_fkey FOREIGN KEY (model_id) REFERENCES catalog.model_profile(id);

ALTER TABLE ONLY catalog.model_release
    ADD CONSTRAINT model_release_model_version_id_fkey FOREIGN KEY (model_version_id) REFERENCES catalog.model_profile_version(id);

ALTER TABLE ONLY catalog.model_release
    ADD CONSTRAINT model_release_price_version_id_fkey FOREIGN KEY (price_version_id) REFERENCES catalog.price_rule_version(id);

ALTER TABLE ONLY catalog.model_validation
    ADD CONSTRAINT model_validation_credential_id_fkey FOREIGN KEY (credential_id) REFERENCES catalog.provider_credential(id);

ALTER TABLE ONLY catalog.model_validation
    ADD CONSTRAINT model_validation_release_id_fkey FOREIGN KEY (release_id) REFERENCES catalog.model_release(id);

ALTER TABLE ONLY catalog.price_rule_version
    ADD CONSTRAINT price_rule_version_model_profile_id_fkey FOREIGN KEY (model_profile_id) REFERENCES catalog.model_profile(id);

ALTER TABLE ONLY catalog.provider_check
    ADD CONSTRAINT provider_check_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY catalog.provider_check
    ADD CONSTRAINT provider_check_config_version_id_fkey FOREIGN KEY (config_version_id) REFERENCES catalog.provider_config_version(id);

ALTER TABLE ONLY catalog.provider_check
    ADD CONSTRAINT provider_check_credential_id_fkey FOREIGN KEY (credential_id) REFERENCES catalog.provider_credential(id);

ALTER TABLE ONLY catalog.provider_check
    ADD CONSTRAINT provider_check_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES catalog.provider(id);

ALTER TABLE ONLY catalog.provider_config_version
    ADD CONSTRAINT provider_config_version_preset_version_id_fkey FOREIGN KEY (preset_version_id) REFERENCES catalog.provider_preset_version(id);

ALTER TABLE ONLY catalog.provider_config_version
    ADD CONSTRAINT provider_config_version_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES catalog.provider(id);

ALTER TABLE ONLY catalog.provider_credential
    ADD CONSTRAINT provider_credential_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES catalog.provider(id);

ALTER TABLE ONLY catalog.provider
    ADD CONSTRAINT provider_current_config_fk FOREIGN KEY (id, current_config_version_id) REFERENCES catalog.provider_config_version(provider_id, id);

ALTER TABLE ONLY catalog.provider_preset
    ADD CONSTRAINT provider_preset_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES catalog.provider_preset(id);

ALTER TABLE ONLY catalog.provider_preset_version
    ADD CONSTRAINT provider_preset_version_preset_id_fkey FOREIGN KEY (preset_id) REFERENCES catalog.provider_preset(id);

ALTER TABLE ONLY identity.auth_challenge
    ADD CONSTRAINT auth_challenge_user_id_fkey FOREIGN KEY (user_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.auth_event
    ADD CONSTRAINT auth_event_account_id_fkey FOREIGN KEY (account_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY identity.authority_proposal
    ADD CONSTRAINT authority_proposal_source_user_id_fkey FOREIGN KEY (source_user_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.authority_proposal
    ADD CONSTRAINT authority_proposal_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.authority_proposal
    ADD CONSTRAINT authority_proposal_team_id_fkey FOREIGN KEY (team_id) REFERENCES workspace.team(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.directory_export
    ADD CONSTRAINT directory_export_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.directory_export
    ADD CONSTRAINT directory_export_team_id_fkey FOREIGN KEY (team_id) REFERENCES workspace.team(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.directory_export
    ADD CONSTRAINT directory_export_storage_location_id_fkey FOREIGN KEY (storage_location_id) REFERENCES media.object_location(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.directory_export
    ADD CONSTRAINT directory_export_storage_intent_id_fkey FOREIGN KEY (storage_intent_id) REFERENCES media.storage_work_intent(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.invitation
    ADD CONSTRAINT invitation_accepted_user_id_fkey FOREIGN KEY (accepted_user_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.invitation
    ADD CONSTRAINT invitation_inviter_id_fkey FOREIGN KEY (inviter_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.invitation
    ADD CONSTRAINT invitation_team_id_fkey FOREIGN KEY (team_id) REFERENCES workspace.team(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.mail_delivery
    ADD CONSTRAINT mail_delivery_challenge_id_fkey FOREIGN KEY (challenge_id) REFERENCES identity.auth_challenge(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.mail_delivery
    ADD CONSTRAINT mail_delivery_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES identity.invitation(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.platform_settings
    ADD CONSTRAINT platform_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.security_event
    ADD CONSTRAINT security_event_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.security_event
    ADD CONSTRAINT security_event_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.security_event
    ADD CONSTRAINT security_event_team_id_fkey FOREIGN KEY (team_id) REFERENCES workspace.team(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.session_refresh_token
    ADD CONSTRAINT session_refresh_token_session_id_fkey FOREIGN KEY (session_id) REFERENCES identity.user_session(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity."user"
    ADD CONSTRAINT user_avatar_asset_id_fkey FOREIGN KEY (avatar_asset_id) REFERENCES media.media_asset(id) ON DELETE RESTRICT;

ALTER TABLE ONLY identity.user_session
    ADD CONSTRAINT user_session_account_id_fkey FOREIGN KEY (account_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.media_asset
    ADD CONSTRAINT fk_media_source_operation_project FOREIGN KEY (project_id, source_operation_id) REFERENCES operation.operation(project_id, id);

ALTER TABLE ONLY media.library_command
    ADD CONSTRAINT library_command_actor_scope_user_fk FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.library_command
    ADD CONSTRAINT library_command_library_id_fkey FOREIGN KEY (library_id) REFERENCES media.library(id);

ALTER TABLE ONLY media.library_command
    ADD CONSTRAINT library_command_physical_org_fk FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.library_folder
    ADD CONSTRAINT library_folder_library_id_library_kind_fkey FOREIGN KEY (library_id, library_kind) REFERENCES media.library(id, kind);

ALTER TABLE ONLY media.library_folder
    ADD CONSTRAINT library_folder_library_id_parent_id_fkey FOREIGN KEY (library_id, parent_id) REFERENCES media.library_folder(library_id, id);

ALTER TABLE ONLY media.library_item
    ADD CONSTRAINT library_item_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES media.media_asset(id);

ALTER TABLE ONLY media.library_item
    ADD CONSTRAINT library_item_library_id_fkey FOREIGN KEY (library_id) REFERENCES media.library(id);

ALTER TABLE ONLY media.library_item
    ADD CONSTRAINT library_item_library_id_folder_id_fkey FOREIGN KEY (library_id, folder_id) REFERENCES media.library_folder(library_id, id);

ALTER TABLE ONLY media.library
    ADD CONSTRAINT library_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.library
    ADD CONSTRAINT library_org_id_personal_actor_id_fkey FOREIGN KEY (org_id, personal_actor_id) REFERENCES identity."user"(org_id, id);

ALTER TABLE ONLY media.library
    ADD CONSTRAINT library_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY media.media_asset
    ADD CONSTRAINT media_asset_object_location_id_fkey FOREIGN KEY (object_location_id, object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY media.media_asset
    ADD CONSTRAINT media_asset_personal_owner_fk FOREIGN KEY (personal_org_id, personal_actor_id) REFERENCES identity."user"(org_id, id);

ALTER TABLE ONLY media.media_asset
    ADD CONSTRAINT media_asset_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY media.object_location
    ADD CONSTRAINT object_location_profile_id_bucket_fkey FOREIGN KEY (profile_id, bucket) REFERENCES media.storage_profile(id, bucket);

ALTER TABLE ONLY media.object_location
    ADD CONSTRAINT object_location_upload_owner_fkey FOREIGN KEY (owner_session_id, profile_id, bucket) REFERENCES media.upload_admission(id, profile_id, bucket);

ALTER TABLE ONLY media.object_location
    ADD CONSTRAINT object_location_work_owner_fkey FOREIGN KEY (owner_intent_id, profile_id, bucket) REFERENCES media.storage_work_intent(id, profile_id, bucket);

ALTER TABLE ONLY media.package_command
    ADD CONSTRAINT package_command_actor_scope_user_fk FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.package_command
    ADD CONSTRAINT package_command_job_id_fkey FOREIGN KEY (job_id) REFERENCES media.package_job(id);

ALTER TABLE ONLY media.package_command
    ADD CONSTRAINT package_command_physical_org_fk FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.package_job
    ADD CONSTRAINT package_job_actor_scope_user_fk FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.package_job
    ADD CONSTRAINT package_job_library_id_fkey FOREIGN KEY (library_id) REFERENCES media.library(id);

ALTER TABLE ONLY media.package_job
    ADD CONSTRAINT package_job_physical_org_fk FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.package_job
    ADD CONSTRAINT package_job_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY media.package_object
    ADD CONSTRAINT package_object_job_id_fkey FOREIGN KEY (job_id) REFERENCES media.package_job(id);

ALTER TABLE ONLY media.package_object
    ADD CONSTRAINT package_object_object_location_id_fkey FOREIGN KEY (object_location_id, object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY media.project_copy_object
    ADD CONSTRAINT project_copy_object_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES media.project_copy_snapshot(id);

ALTER TABLE ONLY media.project_copy_object
    ADD CONSTRAINT project_copy_object_source_location_id_fkey FOREIGN KEY (source_location_id, source_object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY media.project_copy_object
    ADD CONSTRAINT project_copy_object_target_location_id_fkey FOREIGN KEY (target_location_id, target_object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY media.project_copy_receipt
    ADD CONSTRAINT project_copy_receipt_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES media.project_copy_snapshot(id);

ALTER TABLE ONLY media.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_job_id_fkey FOREIGN KEY (job_id) REFERENCES workspace.project_copy_job(id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY media.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_source_project_id_fkey FOREIGN KEY (source_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY media.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_target_project_id_fkey FOREIGN KEY (target_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY media.purge_command
    ADD CONSTRAINT purge_command_actor_scope_user_fk FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.purge_command
    ADD CONSTRAINT purge_command_job_id_fkey FOREIGN KEY (job_id) REFERENCES media.purge_job(id);

ALTER TABLE ONLY media.purge_command
    ADD CONSTRAINT purge_command_physical_org_fk FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.purge_item
    ADD CONSTRAINT purge_item_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES media.media_asset(id);

ALTER TABLE ONLY media.purge_item
    ADD CONSTRAINT purge_item_item_id_fkey FOREIGN KEY (item_id) REFERENCES media.library_item(id);

ALTER TABLE ONLY media.purge_item
    ADD CONSTRAINT purge_item_job_id_fkey FOREIGN KEY (job_id) REFERENCES media.purge_job(id);

ALTER TABLE ONLY media.purge_job
    ADD CONSTRAINT purge_job_actor_scope_user_fk FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.purge_job
    ADD CONSTRAINT purge_job_library_id_fkey FOREIGN KEY (library_id) REFERENCES media.library(id);

ALTER TABLE ONLY media.purge_job
    ADD CONSTRAINT purge_job_physical_org_fk FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.purge_job
    ADD CONSTRAINT purge_job_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY media.purge_object
    ADD CONSTRAINT purge_object_job_id_item_index_fkey FOREIGN KEY (job_id, item_index) REFERENCES media.purge_item(job_id, item_index);

ALTER TABLE ONLY media.purge_object
    ADD CONSTRAINT purge_object_object_location_id_fkey FOREIGN KEY (object_location_id, object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY media.rendition
    ADD CONSTRAINT rendition_media_asset_id_fkey FOREIGN KEY (media_asset_id) REFERENCES media.media_asset(id);

ALTER TABLE ONLY media.rendition
    ADD CONSTRAINT rendition_object_location_id_fkey FOREIGN KEY (object_location_id, object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY media.storage_bucket_evidence
    ADD CONSTRAINT storage_bucket_evidence_profile_id_resource_identity_fkey FOREIGN KEY (profile_id, resource_identity) REFERENCES media.storage_profile(id, resource_identity);

ALTER TABLE ONLY media.storage_config_revision
    ADD CONSTRAINT storage_config_revision_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES media.storage_profile(id);

ALTER TABLE ONLY media.storage_probe_evidence
    ADD CONSTRAINT storage_probe_evidence_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES media.storage_profile(id);

ALTER TABLE ONLY media.storage_probe_intent
    ADD CONSTRAINT storage_probe_intent_profile_id_bucket_fkey FOREIGN KEY (profile_id, bucket) REFERENCES media.storage_profile(id, bucket);

ALTER TABLE ONLY media.storage_route
    ADD CONSTRAINT storage_route_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES media.storage_profile(id);

ALTER TABLE ONLY media.storage_work_intent
    ADD CONSTRAINT storage_work_intent_profile_id_bucket_fkey FOREIGN KEY (profile_id, bucket) REFERENCES media.storage_profile(id, bucket);

ALTER TABLE ONLY media.transfer_command
    ADD CONSTRAINT transfer_command_actor_scope_user_fk FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.transfer_command
    ADD CONSTRAINT transfer_command_job_id_fkey FOREIGN KEY (job_id) REFERENCES media.transfer_job(id);

ALTER TABLE ONLY media.transfer_command
    ADD CONSTRAINT transfer_command_physical_org_fk FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.transfer_item
    ADD CONSTRAINT transfer_item_job_id_fkey FOREIGN KEY (job_id) REFERENCES media.transfer_job(id);

ALTER TABLE ONLY media.transfer_item
    ADD CONSTRAINT transfer_item_source_asset_id_fkey FOREIGN KEY (source_asset_id) REFERENCES media.media_asset(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_job_actor_scope_user_fk FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_job_physical_org_fk FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_job_source_library_id_fkey FOREIGN KEY (source_library_id) REFERENCES media.library(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_job_source_project_id_fkey FOREIGN KEY (source_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_job_target_library_id_fkey FOREIGN KEY (target_library_id) REFERENCES media.library(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_job_target_project_id_fkey FOREIGN KEY (target_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY media.transfer_object
    ADD CONSTRAINT transfer_object_job_id_item_index_fkey FOREIGN KEY (job_id, item_index) REFERENCES media.transfer_item(job_id, item_index);

ALTER TABLE ONLY media.transfer_object
    ADD CONSTRAINT transfer_object_source_location_id_fkey FOREIGN KEY (source_location_id, source_object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY media.transfer_object
    ADD CONSTRAINT transfer_object_target_location_id_fkey FOREIGN KEY (target_location_id, target_object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_source_org_fkey FOREIGN KEY (source_org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_source_scope_fkey FOREIGN KEY (source_scope_id) REFERENCES workspace.creation_scope(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_target_org_fkey FOREIGN KEY (target_org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.transfer_job
    ADD CONSTRAINT transfer_target_scope_fkey FOREIGN KEY (target_scope_id) REFERENCES workspace.creation_scope(id);

ALTER TABLE ONLY media.upload_admission
    ADD CONSTRAINT upload_admission_accepted_asset_id_fkey FOREIGN KEY (accepted_asset_id) REFERENCES media.media_asset(id);

ALTER TABLE ONLY media.upload_admission
    ADD CONSTRAINT upload_admission_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.upload_admission
    ADD CONSTRAINT upload_admission_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY media.upload_admission
    ADD CONSTRAINT upload_admission_profile_id_bucket_fkey FOREIGN KEY (profile_id, bucket) REFERENCES media.storage_profile(id, bucket);

ALTER TABLE ONLY media.upload_request
    ADD CONSTRAINT upload_request_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES media.media_asset(id);

ALTER TABLE ONLY media.upload_request
    ADD CONSTRAINT upload_request_personal_actor_fk FOREIGN KEY (personal_org_id, principal_id) REFERENCES identity."user"(org_id, id);

ALTER TABLE ONLY media.upload_request
    ADD CONSTRAINT upload_request_principal_id_fkey FOREIGN KEY (principal_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY media.upload_request
    ADD CONSTRAINT upload_request_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY mediatool.depth_command
    ADD CONSTRAINT depth_command_job_id_fkey FOREIGN KEY (job_id) REFERENCES mediatool.depth_job(id);

ALTER TABLE ONLY mediatool.depth_job
    ADD CONSTRAINT depth_job_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY mediatool.depth_object
    ADD CONSTRAINT depth_object_job_id_attempt_fkey FOREIGN KEY (job_id, attempt) REFERENCES mediatool.depth_result_intent(job_id, attempt);

ALTER TABLE ONLY mediatool.depth_object
    ADD CONSTRAINT depth_object_object_location_id_fkey FOREIGN KEY (object_location_id, object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY mediatool.depth_result_intent
    ADD CONSTRAINT depth_result_intent_job_id_fkey FOREIGN KEY (job_id) REFERENCES mediatool.depth_job(id);

ALTER TABLE ONLY mediatool.export_command
    ADD CONSTRAINT export_command_job_id_fkey FOREIGN KEY (job_id) REFERENCES mediatool.export_job(id);

ALTER TABLE ONLY mediatool.export_job
    ADD CONSTRAINT export_job_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY mediatool.transcription_command
    ADD CONSTRAINT transcription_command_job_id_fkey FOREIGN KEY (job_id) REFERENCES mediatool.transcription_job(id);

ALTER TABLE ONLY mediatool.transcription_job
    ADD CONSTRAINT transcription_job_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY operation.batch_launch
    ADD CONSTRAINT batch_launch_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES operation.operation(id);

ALTER TABLE ONLY operation.batch_launch
    ADD CONSTRAINT batch_launch_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES catalog.provider(id);

ALTER TABLE ONLY operation.batch
    ADD CONSTRAINT batch_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY operation.batch_launch
    ADD CONSTRAINT fk_batch_launch_batch_project FOREIGN KEY (project_id, batch_id) REFERENCES operation.batch(project_id, id);

ALTER TABLE ONLY operation.operation
    ADD CONSTRAINT fk_operation_batch_project FOREIGN KEY (project_id, batch_id) REFERENCES operation.batch(project_id, id);

ALTER TABLE ONLY operation.operation_output
    ADD CONSTRAINT fk_operation_output_media_project FOREIGN KEY (project_id, media_asset_id) REFERENCES media.media_asset(project_id, id);

ALTER TABLE ONLY operation.operation_output
    ADD CONSTRAINT fk_operation_output_operation_project FOREIGN KEY (project_id, operation_id) REFERENCES operation.operation(project_id, id);

ALTER TABLE ONLY operation.operation
    ADD CONSTRAINT fk_operation_reservation_identity FOREIGN KEY (project_id, id, reservation_id) REFERENCES billing.reservation(project_id, operation_id, id);

ALTER TABLE ONLY operation.operation
    ADD CONSTRAINT fk_operation_reused_project FOREIGN KEY (project_id, reused_from_id) REFERENCES operation.operation(project_id, id);

ALTER TABLE operation.provider_call
    ADD CONSTRAINT fk_provider_call_operation_project FOREIGN KEY (project_id, operation_id) REFERENCES operation.operation(project_id, id);

ALTER TABLE ONLY operation.operation_event
    ADD CONSTRAINT operation_event_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES operation.operation(id);

ALTER TABLE ONLY operation.operation_input
    ADD CONSTRAINT operation_input_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES operation.operation(id);

ALTER TABLE ONLY operation.operation
    ADD CONSTRAINT operation_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY operation.prompt_submission
    ADD CONSTRAINT prompt_submission_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY operation.prompt_submission
    ADD CONSTRAINT prompt_submission_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES operation.operation(id);

ALTER TABLE ONLY operation.prompt_submission
    ADD CONSTRAINT prompt_submission_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY operation.prompt_submission_slot
    ADD CONSTRAINT prompt_submission_slot_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY operation.prompt_submission_slot
    ADD CONSTRAINT prompt_submission_slot_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY operation.provider_binding
    ADD CONSTRAINT provider_binding_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES operation.operation(id);

ALTER TABLE ONLY operation.provider_binding
    ADD CONSTRAINT provider_binding_release_id_fkey FOREIGN KEY (release_id) REFERENCES catalog.model_release(id);

ALTER TABLE ONLY operation.provider_credential_binding
    ADD CONSTRAINT provider_credential_binding_credential_id_fkey FOREIGN KEY (credential_id) REFERENCES catalog.provider_credential(id);

ALTER TABLE ONLY operation.provider_credential_binding
    ADD CONSTRAINT provider_credential_binding_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES operation.provider_binding(operation_id);

ALTER TABLE ONLY operation.provider_result
    ADD CONSTRAINT provider_result_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES operation.provider_credential_binding(operation_id);

ALTER TABLE ONLY operation.provider_trial
    ADD CONSTRAINT provider_trial_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY operation.provider_trial
    ADD CONSTRAINT provider_trial_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES operation.provider_binding(operation_id);

ALTER TABLE ONLY script.action_line
    ADD CONSTRAINT action_line_org_id_project_id_scene_id_fkey FOREIGN KEY (org_id, project_id, scene_id) REFERENCES script.scene(org_id, project_id, id);

ALTER TABLE ONLY script.command
    ADD CONSTRAINT command_actor_id_request_id_fkey FOREIGN KEY (actor_id, request_id) REFERENCES script.request(actor_id, request_id);

ALTER TABLE ONLY script.command_result
    ADD CONSTRAINT command_result_actor_id_request_id_fkey FOREIGN KEY (actor_id, request_id) REFERENCES script.command(actor_id, request_id);

ALTER TABLE ONLY script.command_state
    ADD CONSTRAINT command_state_actor_id_request_id_fkey FOREIGN KEY (actor_id, request_id) REFERENCES script.command(actor_id, request_id);

ALTER TABLE ONLY script.copy_object_intent
    ADD CONSTRAINT copy_object_intent_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES script.copy_snapshot(id);

ALTER TABLE ONLY script.copy_object_state
    ADD CONSTRAINT copy_object_state_target_key_fkey FOREIGN KEY (target_key) REFERENCES script.copy_object_intent(target_key);

ALTER TABLE ONLY script.copy_receipt
    ADD CONSTRAINT copy_receipt_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES script.copy_snapshot(id);

ALTER TABLE ONLY script.dialogue_line
    ADD CONSTRAINT dialogue_character_version_fk FOREIGN KEY (org_id, project_id, character_version_id) REFERENCES bible.character_version(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY script.dialogue_line
    ADD CONSTRAINT dialogue_line_org_id_project_id_scene_id_fkey FOREIGN KEY (org_id, project_id, scene_id) REFERENCES script.scene(org_id, project_id, id);

ALTER TABLE ONLY script.episode
    ADD CONSTRAINT episode_org_id_project_id_confirmed_structure_id_fkey FOREIGN KEY (org_id, project_id, confirmed_structure_id) REFERENCES script.episode_structure(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY script.episode
    ADD CONSTRAINT episode_org_id_project_id_current_structure_id_fkey FOREIGN KEY (org_id, project_id, current_structure_id) REFERENCES script.episode_structure(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY script.episode
    ADD CONSTRAINT episode_org_id_project_id_previous_episode_id_fkey FOREIGN KEY (org_id, project_id, previous_episode_id) REFERENCES script.episode(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY script.episode
    ADD CONSTRAINT episode_org_id_project_id_script_version_id_fkey FOREIGN KEY (org_id, project_id, script_version_id) REFERENCES script.script_version(org_id, project_id, id);

ALTER TABLE ONLY script.episode
    ADD CONSTRAINT episode_org_id_project_id_split_set_id_fkey FOREIGN KEY (org_id, project_id, split_set_id) REFERENCES script.split_set(org_id, project_id, id);

ALTER TABLE ONLY script.episode_structure
    ADD CONSTRAINT episode_structure_org_id_project_id_episode_id_fkey FOREIGN KEY (org_id, project_id, episode_id) REFERENCES script.episode(org_id, project_id, id);

ALTER TABLE ONLY script.import_attempt
    ADD CONSTRAINT import_attempt_job_id_fkey FOREIGN KEY (job_id) REFERENCES script.import_job(id);

ALTER TABLE ONLY script.import_command
    ADD CONSTRAINT import_command_actor_id_request_id_fkey FOREIGN KEY (actor_id, request_id) REFERENCES script.request(actor_id, request_id);

ALTER TABLE ONLY script.import_command
    ADD CONSTRAINT import_command_job_id_fkey FOREIGN KEY (job_id) REFERENCES script.import_job(id);

ALTER TABLE ONLY script.import_file
    ADD CONSTRAINT import_file_job_id_fkey FOREIGN KEY (job_id) REFERENCES script.import_job(id);

ALTER TABLE ONLY script.import_file_result
    ADD CONSTRAINT import_file_result_job_id_attempt_fkey FOREIGN KEY (job_id, attempt) REFERENCES script.import_attempt(job_id, attempt);

ALTER TABLE ONLY script.import_file_result
    ADD CONSTRAINT import_file_result_job_id_position_fkey FOREIGN KEY (job_id, "position") REFERENCES script.import_file(job_id, "position");

ALTER TABLE ONLY script.import_job
    ADD CONSTRAINT import_job_actor_id_request_id_fkey FOREIGN KEY (actor_id, request_id) REFERENCES script.request(actor_id, request_id);

ALTER TABLE ONLY script.import_job
    ADD CONSTRAINT import_job_org_id_project_id_base_version_id_fkey FOREIGN KEY (org_id, project_id, base_version_id) REFERENCES script.script_version(org_id, project_id, id);

ALTER TABLE ONLY script.import_publication
    ADD CONSTRAINT import_publication_job_id_attempt_fkey FOREIGN KEY (job_id, attempt) REFERENCES script.import_attempt(job_id, attempt);

ALTER TABLE ONLY script.import_state
    ADD CONSTRAINT import_state_job_id_fkey FOREIGN KEY (job_id) REFERENCES script.import_job(id);

ALTER TABLE ONLY script.object_intent
    ADD CONSTRAINT object_intent_actor_id_request_id_fkey FOREIGN KEY (actor_id, request_id) REFERENCES script.command(actor_id, request_id);

ALTER TABLE ONLY script.object_intent
    ADD CONSTRAINT object_intent_object_location_id_fkey FOREIGN KEY (object_location_id, object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY script.object_state
    ADD CONSTRAINT object_state_object_key_fkey FOREIGN KEY (object_key) REFERENCES script.object_intent(object_key);

ALTER TABLE ONLY script.object_state
    ADD CONSTRAINT object_state_object_location_id_fkey FOREIGN KEY (object_location_id, object_key) REFERENCES media.object_location(id, object_key);

ALTER TABLE ONLY script.project_state
    ADD CONSTRAINT project_state_org_id_project_id_adopted_version_id_fkey FOREIGN KEY (org_id, project_id, adopted_version_id) REFERENCES script.script_version(org_id, project_id, id);

ALTER TABLE ONLY script.project_state
    ADD CONSTRAINT project_state_org_id_project_id_draft_version_id_fkey FOREIGN KEY (org_id, project_id, draft_version_id) REFERENCES script.script_version(org_id, project_id, id);

ALTER TABLE ONLY script.review_command
    ADD CONSTRAINT review_command_actor_id_request_id_fkey FOREIGN KEY (actor_id, request_id) REFERENCES script.request(actor_id, request_id);

ALTER TABLE ONLY script.scene
    ADD CONSTRAINT scene_org_id_project_id_episode_structure_id_fkey FOREIGN KEY (org_id, project_id, episode_structure_id) REFERENCES script.episode_structure(org_id, project_id, id);

ALTER TABLE ONLY script.script_source
    ADD CONSTRAINT script_source_org_id_project_id_previous_source_id_fkey FOREIGN KEY (org_id, project_id, previous_source_id) REFERENCES script.script_source(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY script.script_source
    ADD CONSTRAINT script_source_org_id_project_id_source_lineage_id_fkey FOREIGN KEY (org_id, project_id, source_lineage_id) REFERENCES script.script_source(org_id, project_id, id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY script.source_control
    ADD CONSTRAINT source_control_actor_id_request_id_fkey FOREIGN KEY (actor_id, request_id) REFERENCES script.request(actor_id, request_id);

ALTER TABLE ONLY script.source_control
    ADD CONSTRAINT source_control_intent_id_fkey FOREIGN KEY (intent_id) REFERENCES script.command_state(id);

ALTER TABLE ONLY script.split_confirmation
    ADD CONSTRAINT split_confirmation_org_id_project_id_candidate_set_id_fkey FOREIGN KEY (org_id, project_id, candidate_set_id) REFERENCES script.split_set(org_id, project_id, id);

ALTER TABLE ONLY script.split_confirmation
    ADD CONSTRAINT split_confirmation_org_id_project_id_formal_set_id_fkey FOREIGN KEY (org_id, project_id, formal_set_id) REFERENCES script.split_set(org_id, project_id, id);

ALTER TABLE ONLY script.split_confirmation
    ADD CONSTRAINT split_confirmation_org_id_project_id_version_id_fkey FOREIGN KEY (org_id, project_id, version_id) REFERENCES script.script_version(org_id, project_id, id);

ALTER TABLE ONLY script.split_set
    ADD CONSTRAINT split_set_org_id_project_id_version_id_fkey FOREIGN KEY (org_id, project_id, version_id) REFERENCES script.script_version(org_id, project_id, id);

ALTER TABLE ONLY script.version_head
    ADD CONSTRAINT version_head_org_id_project_id_candidate_split_set_id_fkey FOREIGN KEY (org_id, project_id, candidate_split_set_id) REFERENCES script.split_set(org_id, project_id, id);

ALTER TABLE ONLY script.version_head
    ADD CONSTRAINT version_head_org_id_project_id_confirmed_split_set_id_fkey FOREIGN KEY (org_id, project_id, confirmed_split_set_id) REFERENCES script.split_set(org_id, project_id, id);

ALTER TABLE ONLY script.version_head
    ADD CONSTRAINT version_head_org_id_project_id_version_id_fkey FOREIGN KEY (org_id, project_id, version_id) REFERENCES script.script_version(org_id, project_id, id);

ALTER TABLE ONLY script.version_source
    ADD CONSTRAINT version_source_org_id_project_id_source_id_fkey FOREIGN KEY (org_id, project_id, source_id) REFERENCES script.script_source(org_id, project_id, id);

ALTER TABLE ONLY script.version_source
    ADD CONSTRAINT version_source_org_id_project_id_version_id_fkey FOREIGN KEY (org_id, project_id, version_id) REFERENCES script.script_version(org_id, project_id, id);

-- Personal account existence is accepted by Identity's immutable registration
-- command; Creation commits the exact source receipt with this scope. The account
-- becomes usable only after Identity has both resource-owner receipts.

ALTER TABLE ONLY workspace.creation_scope
    ADD CONSTRAINT creation_scope_physical_scope_id_fkey FOREIGN KEY (physical_scope_id) REFERENCES workspace.organization(id) ON DELETE RESTRICT;

ALTER TABLE ONLY workspace.creation_scope
    ADD CONSTRAINT creation_scope_team_id_fkey FOREIGN KEY (team_id) REFERENCES workspace.team(id) ON DELETE RESTRICT;

ALTER TABLE ONLY workspace.style_preset
    ADD CONSTRAINT fk_style_preset_project FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY workspace.project_activity
    ADD CONSTRAINT project_activity_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace.project_change_command
    ADD CONSTRAINT project_change_command_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project_change_command
    ADD CONSTRAINT project_change_command_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY workspace.project_change_command
    ADD CONSTRAINT project_change_command_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY workspace.project_copy_command
    ADD CONSTRAINT project_copy_command_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project_copy_command
    ADD CONSTRAINT project_copy_command_copy_job_id_fkey FOREIGN KEY (copy_job_id) REFERENCES workspace.project_copy_job(id);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_execution_actor_id_fkey FOREIGN KEY (execution_actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_scope_fk FOREIGN KEY (owner_scope_id, org_id) REFERENCES workspace.creation_scope(id, physical_scope_id);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_source_project_id_fkey FOREIGN KEY (source_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY workspace.project_copy_job
    ADD CONSTRAINT project_copy_job_target_project_id_fkey FOREIGN KEY (target_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY workspace.project
    ADD CONSTRAINT project_cover_asset_id_fkey FOREIGN KEY (cover_asset_id) REFERENCES media.media_asset(id);

ALTER TABLE ONLY workspace.project_creation_receipt
    ADD CONSTRAINT project_creation_receipt_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project_creation_receipt
    ADD CONSTRAINT project_creation_receipt_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace.project_folder
    ADD CONSTRAINT project_folder_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project_folder_command
    ADD CONSTRAINT project_folder_command_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project_folder_command
    ADD CONSTRAINT project_folder_command_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY workspace.project_folder_command
    ADD CONSTRAINT project_folder_command_scope_fk FOREIGN KEY (owner_scope_id, org_id) REFERENCES workspace.creation_scope(id, physical_scope_id);

ALTER TABLE ONLY workspace.project_folder
    ADD CONSTRAINT project_folder_cover_asset_id_fkey FOREIGN KEY (cover_asset_id) REFERENCES media.media_asset(id);

ALTER TABLE ONLY workspace.project_folder
    ADD CONSTRAINT project_folder_cover_project_id_fkey FOREIGN KEY (cover_project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY workspace.project_folder
    ADD CONSTRAINT project_folder_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY workspace.project_folder_placement
    ADD CONSTRAINT project_folder_placement_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project_folder_placement
    ADD CONSTRAINT project_folder_placement_folder_id_org_id_actor_id_fkey FOREIGN KEY (folder_id, org_id, actor_id) REFERENCES workspace.project_folder(id, org_id, actor_id);

ALTER TABLE ONLY workspace.project_folder_placement
    ADD CONSTRAINT project_folder_placement_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY workspace.project_folder_placement
    ADD CONSTRAINT project_folder_placement_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace.project_folder_placement
    ADD CONSTRAINT project_folder_placement_scope_fk FOREIGN KEY (owner_scope_id, org_id) REFERENCES workspace.creation_scope(id, physical_scope_id);

ALTER TABLE ONLY workspace.project_folder
    ADD CONSTRAINT project_folder_scope_fk FOREIGN KEY (owner_scope_id, org_id) REFERENCES workspace.creation_scope(id, physical_scope_id);

ALTER TABLE ONLY workspace.project
    ADD CONSTRAINT project_initial_canvas_fk FOREIGN KEY (initial_canvas_id, id) REFERENCES canvas.document(id, project_id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY workspace.project
    ADD CONSTRAINT project_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY workspace.project
    ADD CONSTRAINT project_owner_fk FOREIGN KEY (owner_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.project
    ADD CONSTRAINT project_owner_scope_fk FOREIGN KEY (owner_scope_id, org_id) REFERENCES workspace.creation_scope(id, physical_scope_id) ON DELETE RESTRICT;

ALTER TABLE ONLY workspace.project
    ADD CONSTRAINT project_style_preset_id_fkey FOREIGN KEY (style_preset_id) REFERENCES workspace.style_preset(id);

ALTER TABLE ONLY workspace.prompt_customization
    ADD CONSTRAINT prompt_customization_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY workspace.prompt_customization
    ADD CONSTRAINT prompt_customization_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.prompt_draft
    ADD CONSTRAINT prompt_draft_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.prompt_draft
    ADD CONSTRAINT prompt_draft_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY workspace.prompt_draft_receipt
    ADD CONSTRAINT prompt_draft_receipt_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES identity."user"(id);

ALTER TABLE ONLY workspace.prompt_draft_receipt
    ADD CONSTRAINT prompt_draft_receipt_project_id_fkey FOREIGN KEY (project_id) REFERENCES workspace.project(id);

ALTER TABLE ONLY workspace.style_preset
    ADD CONSTRAINT style_preset_org_id_fkey FOREIGN KEY (org_id) REFERENCES workspace.organization(id);

ALTER TABLE ONLY workspace.style_preset
    ADD CONSTRAINT style_preset_owner_scope_fk FOREIGN KEY (owner_scope_id, org_id) REFERENCES workspace.creation_scope(id, physical_scope_id) ON DELETE RESTRICT;

ALTER TABLE ONLY workspace.team
    ADD CONSTRAINT team_avatar_asset_id_fkey FOREIGN KEY (avatar_asset_id) REFERENCES media.media_asset(id) ON DELETE RESTRICT;

ALTER TABLE ONLY workspace.team
    ADD CONSTRAINT team_created_by_fkey FOREIGN KEY (created_by) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY workspace.team_member
    ADD CONSTRAINT team_member_joined_by_fkey FOREIGN KEY (joined_by) REFERENCES identity."user"(id) ON DELETE RESTRICT;

ALTER TABLE ONLY workspace.team_member
    ADD CONSTRAINT team_member_team_id_fkey FOREIGN KEY (team_id) REFERENCES workspace.team(id) ON DELETE RESTRICT;

ALTER TABLE ONLY workspace.team_member
    ADD CONSTRAINT team_member_user_id_fkey FOREIGN KEY (user_id) REFERENCES identity."user"(id) ON DELETE RESTRICT;
