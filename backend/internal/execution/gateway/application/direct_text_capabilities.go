package application

// DirectTextCapabilities limits defaults scoped to reviewed direct protocols. Luna chat
// requires a reasoning override and cannot inherit Responses tool support.
func DirectTextCapabilities(adapter, baseURL, upstream, protocol string) (stream, tools bool) {
	switch {
	case adapter == "deepseek" && baseURL == "https://api.deepseek.com" && protocol == "chat" && (upstream == "deepseek-flash" || upstream == "deepseek-v4-pro"):
		return true, true
	case adapter == "openai" && baseURL == "https://api.openai.com/v1" && protocol == "responses" && upstream == "gpt-6-luna":
		return true, true
	}
	return false, false
}
