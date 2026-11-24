#include <amxmodx>
#include <amxmisc>
#include <json>
#include <reze_const>

#define PLUGIN_NAME     "ReZE Config"
#define PLUGIN_AUTHOR   "ReZE Team"

#define MAX_CFG_PATH    256

static JSON:g_hRoot = Invalid_JSON;
static g_iRevision = 0;
static g_fwdConfigReloaded = INVALID_HANDLE;
static g_szMapName[64];
static g_szMapPrefix[32];

public plugin_natives()
{
	register_library(REZE_LIB_CONFIG);

	register_native("reze_cfg_has",         "Native_CfgHas");
	register_native("reze_cfg_get_int",     "Native_CfgGetInt");
	register_native("reze_cfg_get_float",   "Native_CfgGetFloat");
	register_native("reze_cfg_get_bool",    "Native_CfgGetBool");
	register_native("reze_cfg_get_string",  "Native_CfgGetString");
	register_native("reze_cfg_get_json",    "Native_CfgGetJson");
	register_native("reze_cfg_reload",      "Native_CfgReload");
	register_native("reze_cfg_get_revision","Native_CfgGetRevision");
}

public plugin_precache()
{
	InitMapInfo();
	LoadAllConfigs(false);
}

public plugin_init()
{
	register_plugin(PLUGIN_NAME, REZE_VERSION_STR, PLUGIN_AUTHOR);

	g_fwdConfigReloaded = CreateMultiForward("reze_fw_config_reloaded", ET_IGNORE, FP_CELL);

	if (g_hRoot == Invalid_JSON)
	{
		InitMapInfo();
		LoadAllConfigs(false);
	}
}

public plugin_end()
{
	if (g_hRoot != Invalid_JSON)
	{
		json_free(g_hRoot);
	}

	if (g_fwdConfigReloaded != INVALID_HANDLE)
	{
		DestroyForward(g_fwdConfigReloaded);
		g_fwdConfigReloaded = INVALID_HANDLE;
	}
}

/* ============================================================================
 * Native Implementations
 * ============================================================================ */

// native bool:reze_cfg_has(const path[]);
public bool:Native_CfgHas(plugin, params)
{
	if (g_hRoot == Invalid_JSON)
	{
		return false;
	}

	new szPath[128];
	get_string(1, szPath, charsmax(szPath));
	if (szPath[0] == EOS)
	{
		return false;
	}

	return json_object_has_value(g_hRoot, szPath, JSONError, true);
}

// native reze_cfg_get_int(const path[], default_val = 0);
public Native_CfgGetInt(plugin, params)
{
	new iDefault = get_param(2);
	if (g_hRoot == Invalid_JSON)
	{
		return iDefault;
	}

	new szPath[128];
	get_string(1, szPath, charsmax(szPath));
	if (szPath[0] == EOS)
	{
		return iDefault;
	}

	if (!json_object_has_value(g_hRoot, szPath, JSONNumber, true))
	{
		return iDefault;
	}

	return json_object_get_number(g_hRoot, szPath, true);
}

// native Float:reze_cfg_get_float(const path[], Float:default_val = 0.0);
public Float:Native_CfgGetFloat(plugin, params)
{
	new Float:flDefault = get_param_f(2);
	if (g_hRoot == Invalid_JSON)
	{
		return flDefault;
	}

	new szPath[128];
	get_string(1, szPath, charsmax(szPath));
	if (szPath[0] == EOS)
	{
		return flDefault;
	}

	if (!json_object_has_value(g_hRoot, szPath, JSONNumber, true))
	{
		return flDefault;
	}

	return json_object_get_real(g_hRoot, szPath, true);
}

// native bool:reze_cfg_get_bool(const path[], bool:default_val = false);
public bool:Native_CfgGetBool(plugin, params)
{
	new bool:bDefault = bool:get_param(2);
	if (g_hRoot == Invalid_JSON)
	{
		return bDefault;
	}

	new szPath[128];
	get_string(1, szPath, charsmax(szPath));
	if (szPath[0] == EOS)
	{
		return bDefault;
	}

	if (!json_object_has_value(g_hRoot, szPath, JSONBoolean, true))
	{
		return bDefault;
	}

	return json_object_get_bool(g_hRoot, szPath, true);
}

// native reze_cfg_get_string(const path[], output[], maxlen, const default_val[] = "");
public Native_CfgGetString(plugin, params)
{
	new iMaxLen = get_param(3);
	if (iMaxLen <= 0)
	{
		return 0;
	}

	new szPath[128];
	get_string(1, szPath, charsmax(szPath));

	new szBuf[512];
	if (g_hRoot != Invalid_JSON && szPath[0] != EOS && json_object_has_value(g_hRoot, szPath, JSONString, true))
	{
		json_object_get_string(g_hRoot, szPath, szBuf, charsmax(szBuf), true);
		return set_string(2, szBuf, iMaxLen);
	}

	get_string(4, szBuf, charsmax(szBuf));
	return set_string(2, szBuf, iMaxLen);
}

// native JSON:reze_cfg_get_json(const path[]);
public JSON:Native_CfgGetJson(plugin, params)
{
	if (g_hRoot == Invalid_JSON)
	{
		return Invalid_JSON;
	}

	new szPath[128];
	get_string(1, szPath, charsmax(szPath));
	if (szPath[0] == EOS)
	{
		return json_deep_copy(g_hRoot);
	}

	if (!json_object_has_value(g_hRoot, szPath, JSONError, true))
	{
		return Invalid_JSON;
	}

	new JSON:hVal = json_object_get_value(g_hRoot, szPath, true);
	if (hVal == Invalid_JSON)
	{
		return Invalid_JSON;
	}

	new JSON:hCopy = json_deep_copy(hVal);
	json_free(hVal);
	return hCopy;
}

// native bool:reze_cfg_reload();
public bool:Native_CfgReload(plugin, params)
{
	return LoadAllConfigs(true);
}

// native reze_cfg_get_revision();
public Native_CfgGetRevision(plugin, params)
{
	return g_iRevision;
}

/* ============================================================================
 * Internal Cascading Config Loader & Deep Merge
 * ============================================================================ */

static InitMapInfo()
{
	get_mapname(g_szMapName, charsmax(g_szMapName));
	strtolower(g_szMapName);

	g_szMapPrefix[0] = EOS;
	new iPos = contain(g_szMapName, "_");
	if (iPos > 0)
	{
		new iCopyLen = min(iPos, charsmax(g_szMapPrefix));
		copy(g_szMapPrefix, iCopyLen, g_szMapName);
	}
}

static bool:LoadAllConfigs(bool:bFireForward)
{
	new szBaseDir[MAX_CFG_PATH];
	get_configsdir(szBaseDir, charsmax(szBaseDir));
	add(szBaseDir, charsmax(szBaseDir), "/reze");

	new szPath[MAX_CFG_PATH];
	new bool:bCoreOk = false;

	// Layer 1: configs/reze/core.json
	formatex(szPath, charsmax(szPath), "%s/core.json", szBaseDir);
	new JSON:hMerged = ParseJsonObjectFile(szPath, true);
	if (hMerged != Invalid_JSON)
	{
		bCoreOk = true;
	}
	else
	{
		hMerged = json_init_object();
		log_amx("[ReZE Config] WARNING: Could not load %s; using fallback defaults.", szPath);
	}

	// Domain files: classes.json, weapons.json, items.json (and optional shop.json)
	MergeDomainFile(hMerged, szBaseDir, "classes", "classes.json");
	MergeDomainFile(hMerged, szBaseDir, "weapons", "weapons.json");
	MergeDomainFile(hMerged, szBaseDir, "items",   "items.json");
	MergeDomainFile(hMerged, szBaseDir, "shop",    "shop.json");

	// Layer 2: configs/reze/maps/prefixes/<prefix>.json and <prefix>_.json
	if (g_szMapPrefix[0] != EOS)
	{
		formatex(szPath, charsmax(szPath), "%s/maps/prefixes/%s.json", szBaseDir, g_szMapPrefix);
		MergeOverlayFile(hMerged, szPath);

		formatex(szPath, charsmax(szPath), "%s/maps/prefixes/%s_.json", szBaseDir, g_szMapPrefix);
		MergeOverlayFile(hMerged, szPath);
	}

	// Layer 3: configs/reze/maps/<mapname>.json
	if (g_szMapName[0] != EOS)
	{
		formatex(szPath, charsmax(szPath), "%s/maps/%s.json", szBaseDir, g_szMapName);
		MergeOverlayFile(hMerged, szPath);
	}

	if (g_hRoot != Invalid_JSON)
	{
		json_free(g_hRoot);
	}
	g_hRoot = hMerged;
	g_iRevision++;

	server_print("[ReZE Config] Loaded configuration (rev %d, map: %s, prefix: %s).",
		g_iRevision, g_szMapName, g_szMapPrefix[0] ? g_szMapPrefix : "none");

	if (bFireForward && g_fwdConfigReloaded != INVALID_HANDLE)
	{
		new iRet;
		ExecuteForward(g_fwdConfigReloaded, iRet, g_iRevision);
	}

	return bCoreOk;
}

static JSON:ParseJsonObjectFile(const szPath[], bool:bWarnIfMissing)
{
	if (!file_exists(szPath))
	{
		if (bWarnIfMissing)
		{
			log_amx("[ReZE Config] File not found: %s", szPath);
		}
		return Invalid_JSON;
	}

	new JSON:hParsed = json_parse(szPath, true, true);
	if (hParsed == Invalid_JSON)
	{
		log_amx("[ReZE Config] ERROR: Invalid JSON syntax in %s", szPath);
		return Invalid_JSON;
	}

	if (!json_is_object(hParsed))
	{
		log_amx("[ReZE Config] ERROR: Root of %s must be a JSON object", szPath);
		json_free(hParsed);
		return Invalid_JSON;
	}

	return hParsed;
}

static MergeDomainFile(JSON:hRoot, const szBaseDir[], const szDomainKey[], const szFileName[])
{
	new szPath[MAX_CFG_PATH];
	formatex(szPath, charsmax(szPath), "%s/%s", szBaseDir, szFileName);

	if (!file_exists(szPath))
	{
		return;
	}

	new JSON:hDomain = json_parse(szPath, true, true);
	if (hDomain == Invalid_JSON)
	{
		log_amx("[ReZE Config] ERROR: Failed to parse domain file %s", szPath);
		return;
	}

	if (json_is_object(hDomain) && json_object_has_value(hRoot, szDomainKey, JSONObject, false))
	{
		new JSON:hExisting = json_object_get_value(hRoot, szDomainKey, false);
		if (hExisting != Invalid_JSON)
		{
			JsonDeepMerge(hExisting, hDomain);
			json_free(hExisting);
		}
	}
	else
	{
		json_object_set_value(hRoot, szDomainKey, hDomain, false);
	}

	json_free(hDomain);
}

static MergeOverlayFile(JSON:hRoot, const szPath[])
{
	new JSON:hOverlay = ParseJsonObjectFile(szPath, false);
	if (hOverlay == Invalid_JSON)
	{
		return;
	}

	JsonDeepMerge(hRoot, hOverlay);
	json_free(hOverlay);
}

static JsonDeepMerge(JSON:hDest, const JSON:hSrc)
{
	new iCount = json_object_get_count(hSrc);
	new szKey[64];

	for (new i = 0; i < iCount; i++)
	{
		json_object_get_name(hSrc, i, szKey, charsmax(szKey));
		new JSON:hSrcVal = json_object_get_value_at(hSrc, i);
		if (hSrcVal == Invalid_JSON)
		{
			continue;
		}

		if (json_is_object(hSrcVal) && json_object_has_value(hDest, szKey, JSONObject, false))
		{
			new JSON:hDestVal = json_object_get_value(hDest, szKey, false);
			if (hDestVal != Invalid_JSON)
			{
				JsonDeepMerge(hDestVal, hSrcVal);
				json_free(hDestVal);
			}
		}
		else
		{
			json_object_set_value(hDest, szKey, hSrcVal, false);
		}

		json_free(hSrcVal);
	}
}
