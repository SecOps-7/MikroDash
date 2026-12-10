package server

import "encoding/json"

// aiLanguages maps a browser language code to the English name the model is
// told to answer in. The code arrives from the browser, so this map is the
// whole of what is trusted: a code that is not a key here (English included)
// adds nothing to the prompt, and the sent string is never interpolated.
// internal/verify keeps the keys equal to the browser's LANGS minus en.
var aiLanguages = map[string]string{
	"pt-BR": "Brazilian Portuguese",
	"es":    "Spanish",
	"id":    "Indonesian",
	"de":    "German",
	"ru":    "Russian",
	"it":    "Italian",
	"uk":    "Ukrainian",
	"pl":    "Polish",
	"zh-CN": "Simplified Chinese",
}

// aiLanguageLine is the one instruction a non-English page adds to the system
// prompt, or "" for English and for anything unknown.
func aiLanguageLine(lang string) string {
	name, ok := aiLanguages[lang]
	if !ok {
		return ""
	}
	return "Answer in " + name + ". Keep RouterOS commands, menu paths, property names and values in English."
}

// uiLangOf reads a `ui:lang` frame, `{lang}`: the language a browser shows its
// pages in. A code aiLanguages does not know reads as "" (English); ok is false
// only for a frame that does not parse, which changes nothing.
func uiLangOf(raw json.RawMessage) (lang string, ok bool) {
	var in struct {
		Lang string `json:"lang"`
	}
	if json.Unmarshal(raw, &in) != nil {
		return "", false
	}
	if _, known := aiLanguages[in.Lang]; !known {
		return "", true
	}
	return in.Lang, true
}

// overviewPromptIn is the overview card's prompt in one language: the same
// prompt, plus the language line for anything but English.
func overviewPromptIn(prompt, lang string) string {
	if line := aiLanguageLine(lang); line != "" {
		return prompt + "\n\n" + line
	}
	return prompt
}

// overviewKeyIn is a cache key for one language, so two viewers of one line
// in two languages keep a line each rather than evicting each other.
func overviewKeyIn(key, lang string) string {
	if key == "" {
		return ""
	}
	return key + "|" + lang
}
