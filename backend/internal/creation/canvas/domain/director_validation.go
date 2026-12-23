package domain

// Validate checks both director workspaces without changing the shared document.
func (c DirectorConfig) Validate() error {
	if c.Version != 2 || !validDirectorWorkspaces(c) {
		return ErrInvalidCommand
	}
	return nil
}
