package server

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
